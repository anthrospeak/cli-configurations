function clean(value) {
  return String(value ?? '').trim() || null
}

function address(line, city, postal, unit) {
  const town = clean(city)?.toUpperCase()
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(postal))
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|N A|NOT AVAILABLE|VACANT|PLACEHOLDER|DUMMY|INVALID)\b/
  let street = String(line ?? '').toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const secondary = /,?\s+(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)$/.exec(street)
  const separate = clean(unit)?.toUpperCase().replace(/^(?:APT |UNIT |STE |SUITE |SPACE |#)\s*/, '')
  if (secondary && separate && secondary[1] !== separate) throw Error('Conflicting unit identifiers')
  const identifier = separate ?? secondary?.[1] ?? null
  if (secondary) street = street.slice(0, secondary.index)
  if (!town || !/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town) || !zip || !/^9[56]/.test(zip[1]) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9 '-]+$/.test(street) || invalid.test(street) ||
      /\b(?:APT|UNIT|SUITE|STE|SPACE)\b/.test(street) ||
      (identifier != null && (/^0+$/.test(identifier) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(identifier) || invalid.test(identifier))))
    throw Error('Invalid or incomplete Sacramento situs')
  const tokens = street.split(' ')
  const number = tokens.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const expanded = { STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', BOULEVARD: 'Blvd', DRIVE: 'Dr', PLACE: 'Pl',
    COURT: 'Ct', LANE: 'Ln', CIRCLE: 'Cir', HIGHWAY: 'Hwy', PARKWAY: 'Pkwy', TERRACE: 'Ter', TRAIL: 'Trl' }
  const suffixes = 'St Ave Rd Blvd Way Dr Pl Ct Ln Cir Hwy Pkwy Ter Loop Trl Sq Aly Expy Plz Mall Walk Path'.split(' ')
  const suffix = expanded[tokens.at(-1)] ?? suffixes.find(s => s.toUpperCase() === tokens.at(-1))
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (!/[A-Z]/.test(name) || tokens.some(s => direction.test(s)) || /\b(?:ST|AVE|RD|BLVD|WAY|DR|CT|LN) \d/.test(name))
    throw Error('Missing or ambiguous street name')
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix ?? null, route_number: null, unit_identifier: identifier,
    city_name: town, county_name: 'Sacramento', state_code: 'CA', country_code: 'US',
    postal_code: zip[1], plus_four_postal_code: zip[2] ?? null,
  }
}

function situs(parcel, request) {
  if (typeof parcel?.APN !== 'string' || !/^\d{14}$/.test(parcel.APN) || /^0+$/.test(parcel.APN) ||
      request?.url !== 'https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/public/' + parcel.APN ||
      request.method !== 'GET' || (parcel.APN_DASH && parcel.APN_DASH.replace(/-/g, '') !== parcel.APN))
    throw Error('Assessor parcel mismatch')
  const site = address(parcel.SitusAddress1, parcel.City, parcel.SitusZip, parcel.Unit)
  if (clean(parcel.FullAddress)) {
    const full = address(parcel.FullAddress, parcel.City, parcel.SitusZip, parcel.Unit)
    if (Object.keys(site).some(key => full[key] !== site[key])) throw Error('Conflicting assessor street or unit')
  }
  const locality = clean(parcel.SitusAddress2)?.toUpperCase()
  const cityZip = /^([A-Z '-]+),?\s+CA\s+(\d{5})(?:-?(\d{4}))?$/.exec(locality)
  if (locality && (!cityZip || cityZip[1].trim() !== site.city_name || cityZip[2] !== site.postal_code ||
      (cityZip[3] && site.plus_four_postal_code && cityZip[3] !== site.plus_four_postal_code)))
    throw Error('Conflicting assessor city or ZIP')
  return site
}

const endpoint = 'https://services1.arcgis.com/5NARefyPVtAeuJPU/arcgis/rest/services/Permits/FeatureServer/0/query'

// Pacific time under the US DST rules in force since 2007.
function issueDate(ms) {
  if (!Number.isFinite(ms)) return null
  const year = new Date(ms).getUTCFullYear()
  if (!(year >= 2007 && year <= 9999)) throw Error('Unsupported permit year')
  const sunday = (month, day, hour) => {
    const start = Date.UTC(year, month, day, hour)
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000
  }
  const daylight = ms >= sunday(2, 8, 10) && ms < sunday(10, 1, 9)
  return new Date(ms - (daylight ? 7 : 8) * 3600000).toISOString().slice(0, 10)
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
  const request = requestFor('permit')
  const where = request?.multiValueQueryString?.where
  if (request?.url !== endpoint || request.method !== 'GET' || where?.length !== 1 ||
      data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      !Number.isSafeInteger(record.OBJECTID) || where[0] !== 'OBJECTID=' + record.OBJECTID ||
      !record.Application?.trim() || !issueDate(record.ISSUED_DATE))
    throw Error('Issued permit mismatch')
  const parcel = JSON.parse(await readCapture('parcel'))
  const site = situs(parcel, requestFor('parcel'))
  if (record.Parcel_Number !== parcel.APN) throw Error('Permit parcel mismatch')
  const parts = /^(.*?),\s*([^,]+),\s*CA\s+(\d{5}(?:-?\d{4})?)$/i.exec(record.Address?.trim())
  const permitSite = address(parts?.[1], parts?.[2], parts?.[3])
  if (Object.keys(site).some(k => site[k] !== permitSite[k] &&
      (k !== 'plus_four_postal_code' || (site[k] && permitSite[k])))) throw Error('Permit situs mismatch')

  const activity = String(record.ActivityCode || '')
  const categories = [
    [/demolition|wreck/i, 'Demolition'], [/re-?roof/i, 'Roofing'], [/solar/i, 'Solar'],
    [/electric/i, 'Electrical'], [/plumbing/i, 'Plumbing'], [/hvac/i, 'MechanicalHVAC'],
    [/pool|spa\b/i, 'PoolSpaInstallation'], [/^\s*(?:[A-Z0-9]+\s+)?(?:BUILDING )?ADDITION\b/i, 'BuildingAddition'],
  ]
  const matches = categories.filter(([pattern]) => pattern.test(activity))
  const type = matches.length === 1 && !activity.includes('/') ? matches[0][1] : null
  const applied = issueDate(record.APPLIED_DATE)
  const issued = issueDate(record.ISSUED_DATE)
  const finaled = issueDate(record.FINALED_DATE)
  if ((applied && applied > issued) || (finaled && finaled < issued)) throw Error('Inconsistent permit dates')
  const statuses = {
    Completed: 'Completed', Finaled: 'Completed', Issued: 'Permitted', Cancelled: 'Cancelled',
    Withdrawn: 'Cancelled', 'On Hold': 'OnHold', 'In Progress': 'InProgress',
  }
  const status = statuses[record.Application_Status] ?? null
  await writeJson('property_improvement', {
    permit_number: record.Application,
    application_received_date: applied,
    permit_issue_date: issued,
    permit_close_date: finaled,
    improvement_type: type ?? null,
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  })
  await writeJson('normalized_address', site)
  await writeJson('parcel', { parcel_identifier: record.Parcel_Number })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await source('parcel', ['parcel', 'normalized_address'])
  await source('permit', ['property_improvement', 'parcel', 'normalized_address'])
}
