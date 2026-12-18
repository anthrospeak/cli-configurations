// Rome-Floyd GIS, PRC June 2025. Only LOCATION is the property address.
const url =
  'https://services2.arcgis.com/nV67H1IJR8GS6SAA/arcgis/rest/services/PRC_20250630/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) => typeof id === 'string' && /^[A-Z]\d{2}[A-Z]?\d{3}[A-Z0-9]{0,6}$/.test(id)
const key = (id) => id
const query = (id) => ({
  where: ["PARCEL_NO='" + key(id) + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnCentroid: ['true'],
  returnGeometry: ['false'],
  f: ['json'],
})
const missing =
  /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|UNLISTED|UNDISCLOSED|UNDEVELOPED|UNASSIGNABLE|UNK|UNDEFINED|UNDETERMINED|VACANT|PENDING|MULTIPLE|VARIOUS|NONE|NULL|NA|N A|NO (?:NAME|ADDRESS|STREET)|NOT (?:APPLICABLE|ASSIGNED|AVAILABLE|PROVIDED|KNOWN)|REDACTED|NONAME|NO SITUS|NO LOCATION|T\.B\.D|TBD|TBA|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg Sq St Ter Trce Trl Vw Way Xing Pt Cv Bnd Run Walk Ext'.split(
    ' ',
  )
function address(raw, legal = '') {
  const line = clean(raw)
  const m =
    /^([1-9]\d*[A-Z]?) (?:#([A-Z0-9-]+) )?(.+?)(?: (?:#|UNIT |APT |STE |SUITE ) *([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    missing.test(line) ||
    /\b(?:P\.?\s*O\.? BOX|PRIVATE MAILBOX|GENERAL DELIVERY|N\/A)\b/.test(line)
  )
    throw Error('Missing or placeholder Floyd address')
  const unit = m[4] || m[2] || null
  const condo = /\bCONDOS?\b|\bCONDOMINIUMS?\b/.test(legal)
  const other = [...legal.matchAll(/\bUNIT\s*#?([A-Z0-9-]+)\b/g)]
  if (
    (m[2] && m[4] && m[2] !== m[4]) ||
    (unit && !/^(?!0+$)(?!APT$|UNIT$|STE$|SUITE$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (condo && !unit) ||
    other.some((x) => x[1] !== unit)
  )
    throw Error('Missing or conflicting Floyd unit')
  const words = m[3].split(' ')
  let number = m[1]
  // The assessor places single-letter house suffixes in NUMBER before the road name.
  if (words.length >= 3 && /^[A-Z]$/.test(words[0]) && !direction.test(words[0]))
    number += ' ' + words.shift()
  const pre = words.length >= 3 && direction.test(words[0]) ? words.shift() : null
  const post = words.length >= 3 && direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  const suffix =
    {
      ROAD: 'Rd',
      AVENUE: 'Ave',
      LANE: 'Ln',
      DRIVE: 'Dr',
      STREET: 'St',
      HIGHWAY: 'Hwy',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      TRAIL: 'Trl',
      BOULEVARD: 'Blvd',
    }[last] || suffixes.find((t) => t.toUpperCase() === last)
  if (suffix) words.pop()
  const street = words.join(' ')
  if (
    !suffix ||
    /^\d+\s+/.test(street) ||
    /\b(?:APT|UNIT|SUITE|STE|LOT|BLDG|TRLR)[0-9]/.test(street) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    words.some((w) => direction.test(w)) ||
    /\b(?:PO BOX|P O BOX|UNIT|LOT|BLDG|SUITE|STE|APT|TRLR|ROOM|FLOOR|RD|DR|AVE|LN|HWY|CT|CIR|WAY|PL|TRL)\b/.test(
      street,
    )
  )
    throw Error('Ambiguous Floyd street')
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Floyd',
  }
}
function point(x, y) {
  return (
    Number.isFinite(x) && Number.isFinite(y) && x > -85.49 && x < -84.99 && y > 34.06 && y < 34.6
  )
}
function unpack(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw Error('Missing or incomplete Floyd parcel')
  const f = data.features[0],
    a = f.attributes
  if (
    !a ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    a.PARCEL_NO !== key(id) ||
    typeof a.LOCATION !== 'string' ||
    !point(f.centroid?.x, f.centroid?.y)
  )
    throw Error('Conflicting Floyd parcel or location')
  const legal = clean(a.LEGAL_DESC)
  const site = address(a.LOCATION, legal)
  // Each recorded transfer repeats the property card. Never collapse a different site or building into the first.
  const varying = new Set([
    'OBJECTID',
    'GRANTEE',
    'GRANTOR',
    'DEEDPAGE',
    'SALEDATE',
    'SALEPRICE',
    'REASON',
  ])
  const ids = new Set()
  for (const row of data.features) {
    const b = row.attributes
    if (
      !b ||
      !Number.isSafeInteger(b.OBJECTID) ||
      b.OBJECTID < 1 ||
      ids.has(b.OBJECTID) ||
      JSON.stringify(row.geometry) !== JSON.stringify(f.geometry) ||
      row.centroid?.x !== f.centroid.x ||
      row.centroid?.y !== f.centroid.y ||
      Object.keys({ ...a, ...b }).some((k) => !varying.has(k) && a[k] !== b[k])
    )
      throw Error('Conflicting Floyd property cards')
    ids.add(b.OBJECTID)
  }

  return { a, site, legal, centroid: f.centroid, rows: data.features.map((v) => v.attributes) }
}
function transfers(rows) {
  const history = [],
    byDeed = new Map()
  for (const row of rows) {
    const { SALEDATE: date, SALEPRICE: price } = row
    const deed = clean(row.DEEDPAGE)
    if (date == null && !price && !deed && !clean(row.GRANTEE) && !clean(row.GRANTOR)) continue
    if (
      !Number.isSafeInteger(date) ||
      date % 86400000 ||
      date === 0 ||
      date <= Date.UTC(1900, 0, 1) ||
      date > Date.UTC(2025, 5, 30) ||
      (price != null && (!Number.isSafeInteger(price) || price < 0)) ||
      (row.DEEDPAGE != null && typeof row.DEEDPAGE !== 'string')
    )
      throw Error('Invalid Floyd transfer')
    const iso = new Date(date).toISOString().slice(0, 10)
    const t = { iso, price, deed, row }
    const usable = /^\d{10}$/.test(deed) && !/^0+$/.test(deed)
    if (usable) {
      const prev = byDeed.get(deed)
      if (
        prev &&
        (prev.iso !== iso ||
          prev.price !== price ||
          ['GRANTEE', 'GRANTOR'].some((k) => clean(prev.row[k]) !== clean(row[k])))
      )
        throw Error('Conflicting Floyd deed records')
      byDeed.set(deed, t)
    }
    // A count on this same layer checks for shared consideration without fetching other properties.
    if (price > 0) {
      const where =
        "(SALEDATE=DATE '" +
        iso +
        "' AND SALEPRICE=" +
        price +
        ')' +
        (usable ? " OR DEEDPAGE='" + deed + "'" : '')
      t.check = { where: [where], returnCountOnly: ['true'], f: ['json'] }
      t.name = 'price' + row.OBJECTID
    }
    history.push(t)
  }
  return history.sort((x, y) => y.row.SALEDATE - x.row.SALEDATE || y.row.OBJECTID - x.row.OBJECTID)
}
function coverage(d) {
  if (d.error || d.exceededTransferLimit || !Number.isSafeInteger(d.count) || d.count < 1)
    throw Error('Unverified Floyd consideration')
  return d.count
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string'
  )
    throw Error('Expected parcel_id only')
  const id = input.parcel_id.replace(/^([A-Z]\d\d) (?=\d)/, '$1')
  if (!valid(id)) throw Error('Invalid Floyd parcel_id')
  async function get(name, multiValueQueryString) {
    const response = await tools.http.request({ url, method: 'GET', multiValueQueryString })
    if (response.status !== 200) throw Error('Floyd GIS HTTP ' + response.status)
    const result = response.json()
    await tools.capture.save(name, response)
    return result
  }
  const parcel = unpack(await get('parcel', query(id)), id)
  const history = transfers(parcel.rows)
  if (!history.length) throw Error('No Floyd sales history')
  for (const t of history) if (t.check) coverage(await get(t.name, t.check))
}
