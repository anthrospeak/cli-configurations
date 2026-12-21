const pinPattern = /^(?!0{10}$)\d{10}$/
const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function siteAddress(line, city, state, zip) {
  const bad =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNAVAILABLE|NO NAME|NONE|NULL|UNDETERMINED|NOT ASSIGNED|UNDEVELOPED|WITHHELD|REDACTED|PENDING|PLACEHOLDER|NA|MISSING|CONFIDENTIAL|PO BOX)\b/
  const site = clean(line).replaceAll('.', '')
  city = clean(city)
  const m =
    /^((?:0*[1-9]\d*[A-Z]?|\d{1,3}[NSEW]\d{3,4})) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      site,
    )
  if (
    !m ||
    bad.test(site) ||
    bad.test(city) ||
    !/^([A-Z][A-Z '-]+)$/.test(city) ||
    clean(state) !== 'IL' ||
    !/^60\d{3}(-\d{4})?$/.test(clean(zip))
  )
    throw Error('Invalid Kane site address')
  const parts = m[2].split(' '),
    dir = /^(N|NE|NW|S|SE|SW|E|W)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const full = {
    STREET: 'ST',
    LANE: 'LN',
    AVENUE: 'AVE',
    ROAD: 'RD',
    COURT: 'CT',
    PLACE: 'PL',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  const suffixes =
    'St Ln Ave Rd Ct Pl Dr Cir Blvd Pkwy Ter Trl Sq Way Path Walk Run Loop Xing Pt Trce Plz Hwy Aly Row Hts Grv Gln Rdg Cv Crk Mnr Park'.split(
      ' ',
    )
  const last = parts.at(-1)
  const suffix = suffixes.find((x) => x.toUpperCase() === (full[last] || last))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  const route = /^(?:IL |US |STATE )?(?:ROUTE|RTE|HWY) (\d+[A-Z]?)$/.exec(name)
  if (
    (!suffix && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    dir.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|REAR|FL|AND|OR|FLOOR|RD|DR|LN|AVE|BLVD|CT|PL|STREET|ROAD|DRIVE)\b/.test(
      name,
    ) ||
    (!route && /\b\d+\b/.test(name))
  )
    throw Error('Ambiguous site street or unit')
  return {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Kane',
    city_name: city,
    postal_code: clean(zip).slice(0, 5),
    plus_four_postal_code: clean(zip).split('-')[1] || null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: route?.[1] || null,
  }
}

const layer =
  'https://services1.arcgis.com/oRKmdBXD6EbdmVgJ/arcgis/rest/services/KaneCo_IL_Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["PIN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw Error('Expected one Kane parcel in WGS84')
  const { attributes: r, geometry } = data.features[0]
  if (!pinPattern.test(id) || r.PIN !== id || /CONDO/i.test(r.UseCodeDescription))
    throw Error('Wrong PIN or communal geometry')
  const address = siteAddress(r.SiteAddress, r.SiteCity, r.SiteState, r.SiteZip)
  return { r, geometry, address }
}

function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string' ||
    !pinPattern.test(input.parcel_id)
  )
    throw Error('Expected only parcel_id as a ten-digit Kane PIN')
  return input.parcel_id
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200) throw Error('Kane GIS HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('parcel', response)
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
