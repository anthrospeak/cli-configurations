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
  returnGeometry: ['true'],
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
      throw invalidSourceRecord;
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
      throw invalidSourceRecord;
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
        throw invalidSourceRecord;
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
async function mapPreparedRecord({ input, writeJson, writeRelationship, readCaptureBytes }) {
  const captures = input.captures.captures
  const selector = captures.find((c) => c.name === 'parcel')?.request?.multiValueQueryString
    ?.where?.[0]
  const id = /^PARCEL_NO='([A-Z0-9 ]+)'$/.exec(selector)?.[1].replace(' ', '')
  if (!valid(id)) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  const source = (name) => 'source_http_request_' + name
  const seen = new Set()
  async function read(name, want) {
    const req = captures.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      seen.has(name) ||
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.keys(req).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
      !q ||
      Object.keys(q).length !== Object.keys(want).length ||
      Object.entries(want).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected Floyd evidence ' + name)
    seen.add(name)
    await writeJson(source(name), req)
    if (input.capture_documents)
      await link(
        'source_http_request_has_source_document',
        source(name),
        input.capture_documents[name],
      )
    return JSON.parse(readCaptureBytes(name).toString())
  }
  async function entity(type, record, index = '') {
    const name = type + index
    await writeJson(name, record)
    await link(type + '_has_source_http_request', name, source('parcel'))
    return name
  }
  const data = await read('parcel', query(id))
  const { a, site, legal, centroid, rows } = unpack(data, id)
  const condo = /\b(?:CONDOS?|CONDOMINIUMS?)\b/.test(legal)
  const property = {
    parcel_identifier: a.PARCEL_NO,
    property_type: condo ? 'Condominium' : 'LandParcel',
    property_legal_description_text: legal && !missing.test(legal) ? legal : null,
  }
  const plat = /^UNIT\s*#?[A-Z0-9-]+\s+([A-Z0-9 \x27-]+ CONDOS?)\s+PB\s*\d+-\d+$/.exec(legal)
  if (plat && !missing.test(plat[1])) property.subdivision = plat[1]
  const use = {
    A: 'Agricultural',
    V: 'Conservation',
    I: 'Industrial',
    R: 'Residential',
    C: 'Commercial',
    T: 'TransitionalProperty',
    U: 'Utility',
  }[clean(a.DIGCLASS)]
  if (use) property.property_usage_type = use
  const type = {
    'SINGLE FAMILY': 'SingleFamily',
    DUPLEX: 'Duplex',
    TRIPLEX: '3Units',
    QUADPLEX: '4Units',
    TOWNHOUSE: 'Townhouse',
    'MOBILE HOME': 'MobileHome',
    CONDOMINIUM: 'Condominium',
  }[clean(a.OCCUPANCY)]
  if (type && !condo) property.property_type = type
  if (a.YR_BUILT != null && a.YR_BUILT !== 0) {
    if (!Number.isSafeInteger(a.YR_BUILT) || a.YR_BUILT < 1600 || a.YR_BUILT > 2025)
      throw Error('Invalid construction year')
    property.property_structure_built_year = a.YR_BUILT
    if (type) property.build_status = 'Improved'
  }
  if (type && Number.isSafeInteger(a.HEATEDAREA) && a.HEATEDAREA >= 10)
    property.area_under_air = String(a.HEATEDAREA)

  await entity('property', property)
  await link('property_has_address', 'property', await entity('normalized_address', site))
  const loc = {
    longitude: centroid.x,
    latitude: centroid.y,
    lot: /^(?:LOT|LT)\s*(\d+[A-Z]?)\b/.exec(legal)?.[1] || null,
    block: /\b(?:BLK|BLOCK)\s*([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
    section: null,
    range: null,
    township: null,
  }
  await link('property_has_location', 'property', await entity('location', loc))
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await link(
    'property_has_file',
    'property',
    await entity('file', { name: 'Rome-Floyd GIS PRC June 2025 ' + id, original_url }),
  )
  const history = transfers(rows)
  if (!history.length) throw Error('No Floyd transfers')
  for (const t of history) {
    const facts = { ownership_transfer_date: t.iso }
    if (t.check) {
      const n = coverage(await read(t.name, t.check))
      if (
        n === 1 &&
        !/\b(?:MULTI(?:PLE)?[- ]?PARCELS?|PACKAGE|BULK|ASSEMBLAGE|OTHER PARCELS?|COMBINED SALE|\d+ PARCELS)\b/.test(
          legal,
        ) &&
        !history.some((x) => x.iso === t.iso && x.price > 0 && x.price !== t.price)
      )
        facts.purchase_price_amount = t.price
    }
    const ref = '_' + t.row.OBJECTID
    const sale = await entity('sales_history', facts, ref)
    if (t === history[0]) await link('property_has_sales_history', 'property', sale)
    if (t.check) await link('sales_history_has_source_http_request', sale, source(t.name))
    if (t === history[0]) await link('sales_history_has_file', sale, 'file')
  }
  if (seen.size !== captures.length) throw invalidSourceRecord;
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
