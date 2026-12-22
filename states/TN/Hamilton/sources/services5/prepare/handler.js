const layer =
  'https://services5.arcgis.com/74bZbbuf05Ctvbzv/arcgis/rest/services/Chattanooga_Parcels/FeatureServer/0/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const suffix = {
  RD: 'Rd',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  DR: 'Dr',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  WAY: 'Way',
  BLVD: 'Blvd',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  CT: 'Ct',
  COURT: 'Ct',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  PL: 'Pl',
  PLACE: 'Pl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  TER: 'Ter',
  TERRACE: 'Ter',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PIKE: 'Pike',
  LOOP: 'Loop',
  XING: 'Xing',
  CV: 'Cv',
  PT: 'Pt',
  TRCE: 'Trce',
  RUN: 'Run',
  PATH: 'Path',
  SQ: 'Sq',
  WALK: 'Walk',
  RDG: 'Rdg',
  BND: 'Bnd',
}
const bad =
  /\b(?:UNAVAILABLE|UNADDRESSED|UNASSIGNED|UNKNOWN|UNK|UNNAMED|NONE|NULL|N\/?A|TBD|TBA|PENDING|TEST|PLACEHOLDER|VACANT|NOT (?:ASSIGNED|AVAILABLE)|NO ADDRESS|INVALID|UNDEFINED|UNDETERMINED)\b/
function site(value) {
  const raw = clean(value)
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9][A-Z0-9 '-]*?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)| (\d+[A-Z]?))?$/.exec(
      raw,
    )
  if (!m || bad.test(raw)) throw Error('Missing or invalid property address')
  const parts = m[2].split(' '),
    unit = m[3] || m[4] || null
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = suffix[parts.pop()]
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  if (
    !type ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BOX|BLDG|LOT|AND|OR|\d+)\b/.test(name) ||
    parts.some((p) => dir.test(p)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit))
  )
    throw Error('Ambiguous property address or unit')
  return {
    country_code: 'US',
    state_code: 'TN',
    county_name: 'Hamilton',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}

const pattern = /^(\d{3}[A-Z]?) ([A-Z]?) (\d{3})(?:\.(\d{2}))?$/
function parcel(data, id) {
  const m = pattern.exec(id)
  if (!m || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one Hamilton parcel')
  const a = data.features[0].attributes
  const gis = '033' + m[1].padEnd(5) + m[2].padEnd(2) + m[3] + (m[4] || '00')
  if (
    a.TAX_MAP_NO !== id ||
    a.GISLINK !== gis ||
    a.PBA_NUM !== gis + 'P000' ||
    a.MAP !== m[1] ||
    clean(a.GROUP_) !== m[2] ||
    a.PARCEL !== id.split(' ').at(-1)
  )
    throw Error('Conflicting Hamilton identifiers')
  const address = site(a.ADDRESS)
  if (
    clean(a.ADDRESS) !== clean([a.STNUM, a.DIRPFX, a.STNAME, a.TYPESFX].join(' ')) ||
    !clean(a.STNAME) ||
    address.street_number !== a.STNUM ||
    address.street_name !== clean(a.STNAME) ||
    address.street_suffix_type !== suffix[clean(a.TYPESFX)] ||
    (address.street_pre_directional_text || '') !== clean(a.DIRPFX)
  )
    throw Error('Conflicting Hamilton situs')
  return a
}
function sales(a) {
  const result = []
  for (let i = 1; i <= 4; i++) {
    const key = 'SALE' + i,
      date = a[key + 'DATE'],
      price = a[key + 'CONSD'],
      book = clean(a[key + 'BOOK']),
      page = clean(a[key + 'PAGE'])
    if ((date == null || date === -2208988800000) && !price && !book && !page) continue
    if (
      !Number.isSafeInteger(date) ||
      date <= -2208988800000 ||
      date > Date.now() ||
      date % 86400000 !== 0 ||
      (price != null && (!Number.isFinite(price) || price < 0)) ||
      (book && !/^[A-Z0-9-]+$/.test(book)) ||
      (page && !/^[A-Z0-9-]+$/.test(page))
    )
      throw Error('Invalid transfer evidence')
    if (book && page && result.some((e) => e.book === book && e.page === page))
      throw Error('Duplicate transfer reference')
    result.push({
      key: key.toLowerCase(),
      day: new Date(date).toISOString().slice(0, 10),
      price,
      book,
      page,
    })
  }
  return result.sort((x, y) => y.day.localeCompare(x.day))
}
// Count only. No other parcel or party data is requested. One deed may appear in a different slot on each parcel.
function allocation(s) {
  if (!s.book || !s.page || !(s.price > 0)) return null
  return [1, 2, 3, 4]
    .map((n) => {
      const k = 'SALE' + n
      return (
        '(' +
        k +
        "BOOK='" +
        s.book +
        "' AND " +
        k +
        "PAGE='" +
        s.page +
        "') OR (" +
        k +
        "DATE=DATE '" +
        s.day +
        "' AND " +
        k +
        'CONSD=' +
        s.price +
        ')'
      )
    })
    .join(' OR ')
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !pattern.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id in Hamilton tax map format')
  async function query(where, fields) {
    const r = await tools.http.request({
      url: layer,
      method: 'GET',
      multiValueQueryString: { where: [where], ...fields, f: ['json'] },
    })
    if (r.status !== 200) throw Error('Parcel service HTTP ' + r.status)
    return r
  }
  const row = await query("TAX_MAP_NO='" + id + "'", { outFields: ['*'], returnGeometry: ['false'] })
  const a = parcel(row.json(), id)
  await tools.capture.save('parcel', row)
  for (const s of sales(a)) {
    const where = allocation(s)
    if (!where) continue
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const r = await query(where, { returnCountOnly: ['true'] })
    const d = r.json()
    if (d.error || d.exceededTransferLimit || !Number.isSafeInteger(d.count) || d.count < 1)
      throw Error('Inconsistent parcel count')
    await tools.capture.save(s.key, r)
  }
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
