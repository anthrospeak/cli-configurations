const source = 'parcel'
const url =
  'https://gis.cookcountyil.gov/traditional/rest/services/CookViewer3Parcels/MapServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const f = data.features[0],
    r = f.attributes
  if (
    typeof id !== 'string' ||
    !/^\d{14}$/.test(id) ||
    r.PARID !== id ||
    r.PIN14 !== id ||
    r.PIN10 !== id.slice(0, 10) ||
    r.PIN14_dash?.replace(/-/g, '') !== id ||
    (r.pin != null && r.pin !== id) ||
    r.CUR !== 'Y' ||
    r.DEACTIVAT
  )
    throw invalidSourceRecord;
  return f
}

const clean = (x) =>
  typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : ''
function address(line, unit = null, city = null, zip = null, extra = null) {
  const parts = clean(line).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(N|E|S|W|NE|NW|SE|SW)$/
  const pre =
    parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post =
    parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const full = {
    STREET: 'ST',
    AVENUE: 'AVE',
    ROAD: 'RD',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    COURT: 'CT',
    LANE: 'LN',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
  }
  const end = parts.at(-1)
  const suffix =
    'St Ave Rd Dr Blvd Pl Ct Ln Pkwy Ter Cir Way Sq Trl Hwy Plz Path Walk Aly Expy Row Cres Loop'
      .split(' ')
      .find((v) => v.toUpperCase() === (full[end] || end))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  // Reject stray locality or unit text after an apparent suffix.
  if (
    /\S ST /.test(name) ||
    (/\b(AVE|AVENUE|STREET|ROAD|RD|BLVD|LANE|LN|DRIVE|DR|PL|CT|HWY) /.test(
      name,
    ) &&
      !/^AVENUE [A-Z]$/.test(name))
  )
    throw invalidSourceRecord;
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    direction.test(name) ||
    /^(?:ST|STREET|AVE|AVENUE|ROAD|RD|DR|DRIVE|CT|BLVD|PL|LN)$/.test(name) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '\-]+$/.test(name) ||
    /\b(APT|STE|SUITE|UNIT|FLOOR|FL|REAR)\b/.test(name) ||
    / \d+$/.test(name) ||
    /\b(UNKNOWN|UNASSIGNED|NOT APPLICABLE|NOT PROVIDED|NO STREET|UNDEVELOPED|ADDRESS PENDING|UNINCORPORATED AREA|UNDISCLOSED|CONFIDENTIAL|MASKED|UNDETERMINED|REDACTED|VACANT|NO ADDRESS|NO NAME|NOT AVAILABLE|UNAVAILABLE|NOT ASSIGNED|UNNAMED|NO SITUS|TBD|NONE|NULL|NA|WITHHELD|MISSING|PLACEHOLDER)\b/.test(
      [name, unit, city].join(' '),
    ) ||
    (unit !== null && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (city !== null && !/^[A-Z][A-Z '\-]*$/.test(city)) ||
    (zip !== null && !/^60\d{3}$/.test(zip)) ||
    (extra !== null && !/^\d{4}$/.test(extra))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Cook',
    city_name: city,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    postal_code: zip,
    plus_four_postal_code: extra,
    unit_identifier: unit,
    route_number: null,
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== source)
    throw invalidSourceRecord;
  const req = captures[0].request
  if (req.method !== 'GET' || req.url !== url)
    throw Error('Unexpected source request')
  const data = JSON.parse(await readCapture(source))
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const emit = async (type, value, key = type) => {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[source],
  )

  const q = req.multiValueQueryString
  const id = q.where?.[0]?.match(/^PIN14='(\d{14})'$/)?.[1]
  if (
    Object.keys(q).sort().join() !== 'f,outFields,outSR,returnGeometry,where' ||
    !id ||
    q.where.length !== 1 ||
    q.outFields?.join() !== '*' ||
    q.outSR?.join() !== '4326' ||
    q.returnGeometry?.join() !== 'true' ||
    q.f?.join() !== 'json'
  )
    throw invalidSourceRecord;
  const { attributes: r } = parcel(data, id)
  const city = clean(r.CITYNAME),
    zip = clean(r.ZIP1),
    extra = clean(r.ZIP2) || null
  if (
    r.STATECODE !== 'IL' ||
    clean(r.city_state_zip) !==
      city + ', IL ' + zip + (extra ? '-' + extra : '') ||
    clean(r.LOC2)
  )
    throw Error('Conflicting or incomplete property locality')
  let line = clean(r.street_address)
  const unit = clean(r.UNITNO) || null
  if (unit) {
    if (!line.endsWith(' ' + unit)) throw invalidSourceRecord;
    line = line
      .slice(0, -unit.length - 1)
      .replace(/ (APT|UNIT|SUITE|STE|#)$/, '')
  } else if (clean(r.UNITDESC)) throw Error('Incomplete unit')
  const site = address(line, unit, city, zip, extra)
  const { latitude, longitude } = r
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 41 ||
    latitude > 43 ||
    longitude < -89 ||
    longitude > -87
  )
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const usage = {
    Residential: 'Residential',
    Industrial: 'Industrial',
    Commercial: 'Commercial',
    Agricultural: 'Agricultural',
  }[r.major_class_description]
  if (usage) property.property_usage_type = usage
  if (Number.isInteger(r.BLDGSQFT) && r.BLDGSQFT > 0) {
    property.build_status = 'Improved'
    property.total_area = String(r.BLDGSQFT)
  }
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: r.township_name?.trim() || null,
    section: null,
    range: null,
    block: null,
    latitude,
    longitude,
  })
  await link('property_has_location', 'property', 'location')
  const districts = {
    tax_municipality_name: 'Municipal',
    tax_school_elem_dist_name: 'School District',
    tax_school_sec_dist_name: 'School District',
    tax_school_unified_dist_name: 'School District',
    tax_comm_college_dist_name: 'Community College District',
    tax_library_district_name: 'Library District',
    tax_park_district_name: 'Special District',
  }
  const year = r.TAXYR
  const amount = (x) => Number.isSafeInteger(x) && x >= 0
  const total = r.CURRENTVALUE_TOTAL,
    land = r.CURRENTVALUE_LAND,
    building = r.CURRENTVALUE_BLDG
  if (total != null || land != null || building != null) {
    if (
      !Number.isInteger(year) ||
      year < 1900 ||
      !clean(r.current_value_desc).startsWith(year + ' ') ||
      ![total, land, building].every(amount) ||
      land + building !== total
    )
      throw invalidSourceRecord;
    const tax = {
      tax_year: year,
      property_assessed_value_amount: total,
      property_land_amount: land,
      property_building_amount: building,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (r.CURRENTVALUE_HIE_TOT != null) {
      if (!amount(r.CURRENTVALUE_HIE_TOT))
        throw invalidSourceRecord;
      // Home improvement relief alone cannot establish the total of all exemptions.
    }
    await emit('tax', tax)
    await link('property_has_tax', 'property', 'tax')

    const file = {
      name: 'CookViewer ' + r.current_value_desc + ' assessment for ' + id,
      original_url:
        url +
        '?where=' +
        encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
        '&outFields=%2A&returnGeometry=true&outSR=4326&f=json',
    }
    await emit('file', file)
    await link('property_has_file', 'property', 'file')
    await link('tax_has_file', 'tax', 'file')
    if (r.CURRENTVALUE_HIE_TOT > 0) {
      await emit('tax_exemption', {
        tax_year: year,
        exemption_value: r.CURRENTVALUE_HIE_TOT,
        exemption_type: null,
      })
      await link('tax_has_exemptions', 'tax', 'tax_exemption')
    }
    for (const [field, category] of Object.entries(districts)) {
      if (!clean(r[field])) continue
      const kind =
        clean(r[field]) === 'BOARD OF EDUCATION' ? 'School Board' : category
      const key = await emit(
        'tax_authority',
        {
          authority_name: r[field],
          authority_category: kind,
          authority_account_identifier: null,
        },
        'tax_authority_' + field,
      )
      // Both authority relationships are singular. Retain every district with its provenance.
      if (field !== 'tax_municipality_name') continue
      await link('property_has_tax_authority', 'property', key)
      await link('tax_has_authority', 'tax', key)
    }
  } else throw Error('CookViewer has no assessment')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
