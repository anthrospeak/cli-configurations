// City of Aiken PublicGIS parcel points. Aiken County GeoServices parcels,
// Aiken County Assessor CAMA. Only verified City of Aiken tax district sites.
const url =
  'https://utility.arcgis.com/usrsvcs/servers/1449373f385d40b089816eb560902057/rest/services/PublicGIS/MapServer/15/query'
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!000-00-00-000)\d{3}-\d{2}-\d{2}-\d{3}$/.test(id)
const query = (id) => ({
  where: ["PARCEL_ASR='" + id + "' AND TaxDistrict='CITY OF AIKEN'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /\b(?:NONE|NOT ASSIGNED|NOT APPLICABLE|NOT PROVIDED|NO NAME|NO NUMBER|NO LOCATION|UNDEVELOPED|UNLISTED|TBD|TBA|NULL|UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|NOT AVAILABLE|NO ADDRESS|NO SITUS|NO STREET|VACANT|MULTIPLE|VARIOUS|UNDETERMINED|UNDEFINED|UNK|NA|P O BOX|PO BOX|LOT|TRACT|UNLOCATED|TEST|DUMMY)\b/
const point = (x, y) =>
  Number.isFinite(x) &&
  Number.isFinite(y) &&
  x > -82.04 &&
  x < -81.16 &&
  y > 33.17 &&
  y < 33.91
function address(p) {
  if (
    typeof p.LocationAddress !== 'string' ||
    typeof p.LocationCity !== 'string' ||
    typeof p.LocationZip !== 'string'
  )
    throw Error('Missing Aiken location')
  const line = clean(p.LocationAddress).replace(/\.(?= |$)/g, '')
  const city = clean(p.LocationCity)
  const zip = clean(p.LocationZip).match(/^(29[018](?!00)\d{2})(?:-?(\d{4}))?$/)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (.+?)(?:,? (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    p.LocationAddressMultiple !== 'N' ||
    !m ||
    missing.test(line) ||
    /^0+$/.test(m[3]) ||
    !zip ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    missing.test(city) ||
    !['', 'SC'].includes(clean(p.LocationState))
  )
    throw Error('Invalid or multiple Aiken sites')
  // A legal unit alone is insufficient to populate a missing situs unit.
  const unit = clean(p.LegalDescription).match(
    /\b(?:UNIT|APT|SUITE) #?([A-Z0-9-]+)\b/,
  )?.[1]
  if (unit && unit !== m[3]) throw Error('Unresolved legal unit')
  const parts = m[2].split(' ')
  const dir = /^(N|E|S|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'Dr St Ct Rd Ln Blvd Rdg Pl Pkwy Hwy Cir Ter Trl Way Ave Aly Loop Run Pt Cv Walk Xing Sq Path Grv Br Bnd Row Trce Ext Mnr'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  if (
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:AND|OR|APT|UNIT|SUITE|STE|BOX|BLDG|BUILDING|\d+[A-Z]?)\b/.test(name)
  )
    throw Error('Ambiguous Aiken street')
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Aiken',
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] ?? null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] ?? null,
    route_number: null,
  }
}
function record(data, id) {
  const f = data.features?.[0],
    p = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPoint' ||
    p?.TaxDistrict !== 'CITY OF AIKEN' ||
    p.PARCEL_ASR !== id ||
    clean(p.LocationCity) !== 'AIKEN' ||
    !/^2980[13]$/.test(clean(p.LocationZip)) ||
    !point(f.geometry?.x, f.geometry?.y)
  )
    throw Error('Missing, ambiguous or conflicting Aiken parcel')

  // Check the independent address fields on this same feature. AS400 can
  // expand suffixes and omit the trailing directional. Never copy it to situs.
  const site = address(p)
  if (
    p.COAMuni !== 'Yes' ||
    clean(p.ShortAddUnit) !== clean(p.LocationAddress) ||
    !Number.isFinite(p.LAT) ||
    !Number.isFinite(p.LON) ||
    Math.abs(p.LAT - f.geometry.y) > 0.00001 ||
    Math.abs(p.LON - f.geometry.x) > 0.00001
  )
    throw Error('City parcel point mismatch')
  const words = {
    DRIVE: 'DR',
    ROAD: 'RD',
    STREET: 'ST',
    CIRCLE: 'CIR',
    LANE: 'LN',
    COURT: 'CT',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
  }
  const other = clean(p.AS400_Add)
    .split(' ')
    .map((w) => (Object.hasOwn(words, w) ? words[w] : w))
    .join(' ')
  const main = clean(p.LocationAddress)
  if (
    other &&
    other !== main &&
    (!site.street_post_directional_text ||
      site.unit_identifier ||
      other + ' ' + site.street_post_directional_text !== main)
  )
    throw Error('Conflicting municipal address')
  return { p, site, feature: f }
}
function transfer(p) {
  if (p.SaleDate == null) return {}
  if (
    !Number.isSafeInteger(p.SaleDate) ||
    ![14400000, 18000000].includes(p.SaleDate % 86400000) ||
    p.SaleDate < Date.UTC(1900, 0, 2) ||
    Math.floor(p.SaleDate / 86400000) === 0 ||
    p.SaleDate > Date.now()
  )
    throw Error('Invalid sale date')
  const day = new Date(p.SaleDate).toISOString().slice(0, 10)
  const ref = /^(\d+)\s*\/\s*(\d+)$/.exec(clean(p.SaleBookPage))
  const deed =
    ref && Number(ref[1]) && Number(ref[2])
      ? { book: ref[1], page: ref[2] }
      : null
  const amount = p.SalePrice
  if (amount != null && (!Number.isFinite(amount) || amount < 0))
    throw Error('Invalid reported price')
  const multi =
    /\b(?:MULTI(?:PLE)?|OTHER PARCELS?|MULTI[- ]?PARCEL|MULTIPLE[- ]?PARCEL|MORE THAN ONE|BUNDLE|PACKAGE SALE|INCLUDES? OTHER|ADDITIONAL PARCEL|MULTIPLE[- ]?LOT|PARCELS|TRACTS|MULTIPARCEL|MULTILOT|MULTITRACT|MULTITMS|MULTIPLEPARCELS|BULK|GROUP SALE|PACKAGE|ET AL PARCELS|COMBINED|PART OF SALE|\d+ (?:PARCELS|TRACTS)|LOTS? [A-Z0-9-]+ (?:&|AND|THRU|TO))\b|&/.test(
      clean(
        [p.LegalDescription, p.LocationDescription, p.BuildingDescription].join(
          ' ',
        ),
      ),
    )
  // The count is only an allocation guard for this sale. No other parcel is fetched.
  const check =
    deed &&
    amount > 0 &&
    !multi &&
    p.SaleBookPage === deed.book + '/' + deed.page
      ? {
          where: [
            "SaleBookPage='" +
              p.SaleBookPage +
              "' OR (SaleDate=DATE '" +
              day +
              "' AND SalePrice=" +
              amount +
              ')',
          ],
          returnCountOnly: ['true'],
          f: ['json'],
        }
      : null
  return { day, deed, check }
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Missing sale count')
  return data.count === 1
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id in Aiken assessor format')
  async function get(q) {
    const r = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: q,
    })
    if (r.status !== 200) throw Error('North Augusta HTTP ' + r.status)
    return r
  }
  const parcel = await get(query(id))
  const { p } = record(parcel.json(), id)
  const { day, check } = transfer(p)

  await tools.capture.save('parcel', parcel)
  if (check) {
    const count = await get(check)
    unique(count.json())
    await tools.capture.save('allocation', count)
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
