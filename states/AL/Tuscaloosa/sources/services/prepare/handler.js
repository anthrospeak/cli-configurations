// Tuscaloosa County Tax Assessor, ArcGIS item fd22fb624a9f488db9a60eafe1e51b7e.
// Reference only. Further distribution requires the Assessor's permission.
const endpoint =
  'https://services.arcgis.com/AWzSDaKZ41uuVges/arcgis/rest/services/Parcels/FeatureServer/0/query'
const identifier = /^(?!0{16})\d{16}$/
function query(id) {
  return {
    where: ["pclnum='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const feature = data.features?.[0],
    r = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    r?.pclnum !== id ||
    r.Name !== id ||
    typeof r.PCNUM_FMT !== 'string' ||
    !/^\d{2}-\d{2}-\d{2}-\d-\d{3}-\d{3}\.\d{3}$/.test(r.PCNUM_FMT) ||
    r.PCNUM_FMT.replace(/[-.]/g, '') !== id ||
    !Number.isSafeInteger(r.ppin) ||
    r.ppin <= 0
  )
    throw Error('Expected one exact Tuscaloosa parcel')
  if (typeof r.pcliLocati !== 'string') throw Error('Missing property location')
  const site = address(r.pcliLocati)
  if (/\b(?:CONDO|CONDOMINIUM)S?\b/i.test(r.subdDESC) && !site.unit_identifier)
    throw Error('Missing condo unit')
  return { r, site, geometry: feature.geometry }
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const optional = (v) =>
  /^(?:|0+|UNKNOWN|UNASSIGNED|N\/?A|NONE|NULL|TBD|[-.]+)$/i.test(clean(v)) ? null : clean(v)
const missing =
  /\b(?:REDACTED|CONFIDENTIAL|NOT PROVIDED|NOT FOUND|ADDRESS|NONAME|NA|X+|UNKNOWN|UNK|NONE|NULL|MISSING|UNASSIGNED|UNNUMBERED|UNDETERMINED|PLACEHOLDER|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|PENDING|NO (?:ADDRESS|STREET|NUMBER|NAME|SITUS)|UNNAMED|TBD|TBA|VACANT|UNADDRESSED|N\/?A|BOX|TEST|INVALID|MULTIPLE|VARIOUS|UNAVAILABLE|UNDEFINED)\b/
function address(value) {
  const line = clean(value)
    .toUpperCase()
    .replace(/\.(?=\s|$)/g, '')
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE |LOT |TRLR |BLDG )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  if (!m || /^9{5,}/.test(m[1]) || missing.test(line) || /^(?:0+|NA|NIL)$/.test(m[3]))
    throw Error('Invalid street or unit')
  const parts = m[2].split(' ')
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const full = {
    AVENUE: 'AVE',
    STREET: 'ST',
    BOULEVARD: 'BLVD',
    HIGHWAY: 'HWY',
    ROAD: 'RD',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    COVE: 'CV',
    RIDGE: 'RDG',
    TRACE: 'TRCE',
    CROSSING: 'XING',
    POINT: 'PT',
    HOLLOW: 'HOLW',
    MOUNTAIN: 'MTN',
    CREEK: 'CRK',
  }
  const last = parts.at(-1)
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts Pike Vw Park Plz Mtn Lk Crk Holw Hl Ests Lndg Bch Trak Hls'
      .split(' ')
      .find((x) => x.toUpperCase() === (full[last] || last))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!suffix &&
      !/^(?:(?:STATE|COUNTY|CO|US|AL) )?(?:HWY|ROAD|RD|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b(?:RD|ST|DR|LN|AVE|BLVD|CT|CIR|WAY|ROAD|DRIVE|STREET) \d+ /.test(name + ' '))
  )
    throw Error('Ambiguous street or unit')
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number:
      /^(?:(?:STATE|COUNTY|CO|US|AL) )?(?:HWY|ROAD|RD|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
    city_name: null,
    state_code: 'AL',
    county_name: 'Tuscaloosa',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

async function acquireParcel({ input, tools, params = {}, ...extra }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !identifier.test(id) ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params).length ||
    Object.keys(extra).length
  )
    throw Error('Only a 16-digit parcel_id string is accepted')
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200) throw Error('County GIS HTTP ' + response.status)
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
