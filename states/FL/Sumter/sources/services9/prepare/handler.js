const layer =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (typeof id !== 'string' || !/^[A-Z][0-9]{2}[A-Z0-9-]{3,22}[A-Z0-9]$/.test(id))
    throw Error('Expected Sumter parcel number')
  return "CO_NO=70 AND PARCEL_ID='" + id + "'"
}

function address(line, extra, city, postal, state = 'FL') {
  const primary = upper(line).replace(/\./g, '')
  const town = upper(city).replace(/\./g, '')
  const secondary = upper(extra)
  const bad =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBA|TBD|PENDING|MULTIPLE|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,}|P ?O BOX|UNDETERMINED|NOT AVAILABLE|NO NAME|NO STREET|NO SITE|NO CITY|NOT KNOWN|MASKED|INVALID|NO LOCATION|NOT PROVIDED|TO BE|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED|TEST|MISSING|NOT APPLICABLE|NONAME|PROTECTED)\b/
  const unitPattern = /(?:^| )(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const inline = primary.match(unitPattern)
  const other = secondary.match(unitPattern)
  const unit = inline?.[1] || other?.[1] || null
  if (
    bad.test([primary, secondary, town].join(' ')) ||
    !/^[A-Z][A-Z '-]+$/.test(town) ||
    /^(X+|CITY|ADDRESS)$/.test(town) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (secondary && other?.index !== 0) ||
    (inline && other && inline[1] !== other[1]) ||
    /^(0+|X+)$/.test(unit || '')
  )
    throw Error('Missing or ambiguous address or unit')

  const street = primary
    .replace(unitPattern, '')
    .replace(/\bCR (\d+[A-Z]?)$/, 'COUNTY RD $1')
    .replace(/\bSR (\d+[A-Z]?)$/, 'STATE RD $1')
    .replace(/ ROAD$/, ' RD')
    .replace(/ STREET$/, ' ST')
    .replace(/ DRIVE$/, ' DR')
  const road = street.match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) ([1-9]\d*[A-Z]?)$/,
  )
  const m =
    road ||
    street.match(
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PARK|SQ|PLZ|ROW|VW)(?: (N|S|E|W|NE|NW|SE|SW))?$/,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^(?:X+|ADDRESS|STREET|SITE)$/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE|UNIT|APT|STE|SUITE|LOT|BLDG)\b/.test(m[3]) ||
    /\b(?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL|LOOP) \d/.test(m[3])
  )
    throw Error('Missing or ambiguous street')
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: unit,
    route_number: road ? road[5] : null,
    city_name: town,
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}

function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one complete Sumter roll entry')
  const r = data.features[0].attributes
  if (
    r.CO_NO !== 70 ||
    r.PARCEL_ID !== id ||
    r.PARCELNO !== id ||
    r.FILE_T !== 'R' ||
    !Number.isInteger(r.ASMNT_YR) ||
    r.ASMNT_YR < 1900 ||
    r.ASMNT_YR > 2100 ||
    (clean(r.CENSUS_BK) && !/^12119\d+$/.test(clean(r.CENSUS_BK))) ||
    (clean(r.STATE_PAR_) && !clean(r.STATE_PAR_).startsWith('C70-'))
  )
    throw Error('Conflicting Sumter roll or parcel')
  const site = address(r.PHY_ADDR1, r.PHY_ADDR2, r.PHY_CITY, r.PHY_ZIPCD)
  if (clean(r.DOR_UC) === '004' && !site.unit_identifier) throw Error('Condominium without a unit')
  if (!/^(?:321|335|344|347)\d\d$/.test(site.postal_code)) throw Error('Unexpected Sumter ZIP')
  return { r, site: { ...site, county_name: 'Sumter' } }
}

async function acquireParcel({ input, tools, params = {} }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params).length
  )
    throw Error('Expected only parcel_id')
  const id = input.parcel_id
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: [where(id)],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Roll query HTTP ' + response.status)
  record(response.json(), id)
  await tools.capture.save('roll', response)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
