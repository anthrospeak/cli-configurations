const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const validPin = (id) => typeof id === 'string' && /^(?!0{15})\d{10}(?:\d{5}|C[A-Z0-9]{4})$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|NONE|NULL|NA|TBD|VACANT|UNNAMED|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|PO BOX|P O BOX)\b/
const suffixes =
  'Rd St Ln Ct Hl Pl Cir Ave Dr Hwy Trl Blvd Pkwy Ter Way Run Path Loop Walk Hls Xing Rdg Aly Sq Pt Ext Cv Crk Mt Mtn Bnd Hts Vw Grv Plz Knl Knls Mdw Trce Br Gln Spgs Lk Frk Park Ldg Vly'.split(
    ' ',
  )
function address(street, city, zip, unit) {
  const line = clean(street)
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const secondary = clean(unit).replace(/^#/, '')
  const u = match?.[2] || secondary
  const words = (match?.[1] || line).split(' ')
  const number = words.shift()
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words[words.length - 1]) ? words.pop() : null
  const end = words.pop()
  const suffix = suffixes.find((x) => clean(x) === end)
  const name = words.join(' ')
  if (
    !/^(?!0+[A-Z]?$|99999$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(line) ||
    /\b(?:UNIT|STE|APT|SUITE|AND|OR)\b/.test(name) ||
    (secondary && secondary !== u) ||
    (u && (!/^(?!0+$)[A-Z0-9-]+$/.test(u) || missing.test(u))) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(clean(city)) || missing.test(clean(city)) || clean(city) === 'BUNCOMBE')) ||
    (zip && !/^28\d{3}(?:-?\d{4})?$/.test(String(zip)))
  )
    throw Error('Incomplete or conflicting Buncombe situs')
  const plus = String(zip || '')
    .replace('-', '')
    .slice(5)
  return {
    country_code: 'US',
    county_name: 'Buncombe',
    state_code: 'NC',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
    city_name: clean(city) || null,
    postal_code: zip ? String(zip).slice(0, 5) : null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function single(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one complete WGS84 parcel')
  const { centroid, attributes, geometry } = data.features[0]
  if (
    !Number.isFinite(centroid?.x) ||
    !Number.isFinite(centroid?.y) ||
    Math.abs(centroid.x) > 180 ||
    Math.abs(centroid.y) > 90 ||
    !geometry?.rings?.length
  )
    throw Error('Missing parcel geometry or centroid')
  return attributes
}
function iso(text) {
  const d = /^(\d{4})(\d\d)(\d\d)$/.exec(text)
  if (!d || d[1] < '1901' || d[1] > '2099') return null
  const s = d.slice(1).join('-')
  return Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s) ? s : null
}
const endpoint = 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
const where = (id) => "stcntyfips='37021' AND parno='" + id + "'"
const extract = (s) => /^stcntyfips='37021' AND parno='(\d{10}(?:\d{5}|C[A-Z0-9]{4}))'$/.exec(s)?.[1]
function parcel(data, id) {
  const p = single(data)
  if (
    !validPin(id) ||
    p.parno !== id ||
    p.nparno !== '37021_' + id ||
    p.stcntyfips !== '37021' ||
    p.cntyname !== 'Buncombe' ||
    p.stfips !== '37' ||
    p.cntyfips !== '021' ||
    p.sstate !== 'NC' ||
    p.stname !== 'NC'
  )
    throw Error('Wrong parcel or jurisdiction')
  const site = address(p.siteadd, p.scity, p.szip, p.sunit)
  const dedicated = [p.saddpref, p.saddstr, p.saddsttyp, p.saddstsuf].filter(Boolean).join(' ')
  if (
    (id[10] === 'C' && !site.unit_identifier) ||
    !clean(p.saddno) ||
    !clean(p.saddstr) ||
    clean(p.saddno) !== site.street_number ||
    clean(p.saddstr) !== site.street_name ||
    clean(p.saddstname) !== clean(dedicated) ||
    clean(p.saddsttyp) !== clean(site.street_suffix_type) ||
    clean(p.saddpref) !== clean(site.street_pre_directional_text) ||
    clean(p.saddstsuf) !== clean(site.street_post_directional_text)
  )
    throw Error('Conflicting dedicated site address')
  const property = {
    parcel_identifier: p.parno,
    property_legal_description_text: clean(p.legdecfull) || null,
    property_type: site.unit_identifier ? 'Unit' : p.struct === 'Y' ? 'Building' : 'LandParcel',
  }
  if (p.struct === 'Y') property.build_status = 'Improved'
  if (clean(p.subdivisio)) property.subdivision = clean(p.subdivisio)
  if (['RESIDENTIAL', 'MFG HOME SITE'].includes(clean(p.parusedesc)))
    property.property_usage_type = 'Residential'
  if (Number.isInteger(p.structyear) && p.structyear >= 1600 && p.structyear < 2100) {
    if (p.struct === 'N') throw Error('Contradictory structure year')
    property.property_structure_built_year = p.structyear
  }
  return { p, property, site, location: {} }
}
function selector(input, params) {
  if (
    Object.keys(params || {}).length ||
    Array.isArray(input) ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    !validPin(input.parcel_id)
  )
    throw Error('Expected only a 15-character Buncombe parcel_id')
  return input.parcel_id
}
async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [where(id)],
      outFields: ['*'],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Parcel layer HTTP ' + response.status)
  const { p } = parcel(response.json(), id)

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
