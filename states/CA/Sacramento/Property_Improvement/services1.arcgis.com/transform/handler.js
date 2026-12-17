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
  const target = /^Parcel_Number='(\d{14})' AND ISSUED_DATE IS NOT NULL(?: AND OBJECTID=(\d+))?$/.exec(where)
  if (!target || data.features?.length !== 1 || record?.Parcel_Number !== target[1] ||
      (target[2] && String(record.OBJECTID) !== target[2]) || !record.Application || !Number.isFinite(record.ISSUED_DATE)) {
    throw Error('Issued permit mismatch')
  }

  // Convert the county timestamps to Pacific dates (US DST rules since 2007).
  function localDate(ms) {
    if (!Number.isFinite(ms)) return null
    const year = new Date(ms).getUTCFullYear()
    if (year < 2007) throw Error('Historical permit timezone unsupported')
    const sunday = (month, day, hour) => {
      const start = Date.UTC(year, month, day, hour)
      return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000
    }
    const daylight = ms >= sunday(2, 8, 10) && ms < sunday(10, 1, 9)
    return new Date(ms - (daylight ? 7 : 8) * 3600000).toISOString().slice(0, 10)
  }

  const activity = String(record.ActivityCode || '')
  const categories = [
    [/demolition|wreck/i, 'Demolition'], [/re-?roof/i, 'Roofing'], [/solar/i, 'Solar'],
    [/electric/i, 'Electrical'], [/plumbing/i, 'Plumbing'], [/hvac/i, 'MechanicalHVAC'],
    [/pool|spa\b/i, 'PoolSpaInstallation'], [/addition/i, 'BuildingAddition'],
  ]
  const type = categories.find(([pattern]) => pattern.test(activity))?.[1]
  const statuses = {
    Completed: 'Completed', Finaled: 'Completed', Issued: 'Permitted', Cancelled: 'Cancelled',
    Withdrawn: 'Cancelled', 'On Hold': 'OnHold', 'In Progress': 'InProgress',
  }
  const status = statuses[record.Application_Status] ?? null
  await writeJson('property_improvement', {
    permit_number: record.Application,
    application_received_date: localDate(record.APPLIED_DATE),
    permit_issue_date: localDate(record.ISSUED_DATE),
    permit_close_date: localDate(record.FINALED_DATE),
    improvement_type: type ?? 'GeneralBuilding',
    improvement_status: status,
    completion_date: status === 'Completed' ? localDate(record.FINALED_DATE) : null,
    contractor_type: null,
  })
  const parts = /^(.*?),\s*([^,]+),\s*CA\s+(\d{5}(?:-?\d{4})?)$/i.exec(record.Address?.trim())
  await writeJson('normalized_address', address(parts?.[1], parts?.[2], parts?.[3]))
  await writeJson('parcel', { parcel_identifier: record.Parcel_Number })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await source('permit', ['property_improvement', 'parcel', 'normalized_address'])
}
