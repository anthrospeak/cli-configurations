function clean(value) {
  return String(value ?? '').trim() || null
}

function address(line, city, postal, unit) {
  const tokens = String(line ?? '').trim().toUpperCase().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(tokens[0]) ? tokens.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = 'St Ave Rd Blvd Way Dr Pl Ct Ln Cir Hwy Pkwy Ter Loop Trl Sq Aly Expy Plz Mall Walk Path'.split(' ')
  const suffix = tokens.length > 1 ? suffixes.find(s => s.toUpperCase() === tokens.at(-1)) : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const zip = clean(postal)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  const town = clean(city)?.toUpperCase()
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: tokens.some(s => direction.test(s)) ? null : clean(tokens.join(' ')),
    street_suffix_type: suffix ?? null, route_number: null, unit_identifier: clean(unit),
    city_name: town && /^[A-Z '-]+$/.test(town) ? town : null,
    county_name: 'Sacramento', state_code: 'CA', country_code: 'US',
    postal_code: zip?.[1] ?? null, plus_four_postal_code: zip?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const requestFor = name => input.captures.captures.find(c => c.name === name)?.request
  async function source(name, entities) {
    const key = 'source_http_request_' + name
    await writeJson(key, requestFor(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    for (const entity of entities) await link(entity + '_has_source_http_request', entity, key)
  }
  const data = JSON.parse(await readCapture('permit'))
  const record = data.features?.[0]?.attributes
  const where = requestFor('permit')?.multiValueQueryString?.where?.[0]
  const target = /^Parcel_No='(\d{14})' AND Rpt_Status='Issued'(?: AND OBJECTID=(\d+))?$/.exec(where)
  if (!target || data.features?.length !== 1 || record?.Parcel_No !== target[1] ||
      (target[2] && String(record.OBJECTID) !== target[2]) || !record.Application || record.Rpt_Status !== 'Issued') {
    throw Error('Issued city permit mismatch')
  }

  // Status_Date is the date of the reported issuance, even when Current_Status has since changed.
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(record.Status_Date)
  if (!match) throw Error('Missing city issuance date')
  const issued = [match[3], match[1], match[2]].join('-')
  if (!Number.isFinite(Date.parse(issued)) || new Date(issued).toISOString().slice(0, 10) !== issued) {
    throw Error('Invalid city issuance date')
  }
  const statuses = {
    Finaled: 'Completed', Issued: 'Permitted', Cancelled: 'Cancelled', 'On Hold': 'OnHold',
  }
  const construction = { Residential: 'ResidentialConstruction', Commercial: 'CommercialConstruction' }
  const activity = clean(record.Activity_Code)?.toUpperCase()
  const action = record.Sub_Type === 'New Building' || /\bNEW CONSTRUCTION\b/.test(activity) ? 'New'
    : /\bGENERAL REPAIR\b/.test(activity) ? 'Repair'
    : /\bINTERIOR REM(?:ODEL)?-RES\b/.test(activity) ? 'Alteration' : null
  const type = record.Sub_Type === 'New Building' ? construction[record.Type] : null
  await writeJson('property_improvement', {
    permit_number: record.Application,
    application_received_date: null,
    permit_issue_date: issued,
    permit_close_date: null,
    improvement_type: type ?? 'GeneralBuilding',
    improvement_action: action,
    improvement_status: statuses[record.Current_Status] ?? null,
    completion_date: null,
    contractor_type: null,
  })
  await writeJson('normalized_address', address(record.Address, 'Sacramento', record.ZIP))
  await writeJson('parcel', { parcel_identifier: record.Parcel_No })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await source('permit', ['property_improvement', 'parcel', 'normalized_address'])
}
