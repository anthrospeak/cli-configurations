// Richmond City Assessor, ProVal snapshot. The feature's property street
// has no locality or ZIP. Parcel numbers are fixed-width, space-padded text.
const url =
  'https://services1.arcgis.com/k3vhq11XkBNeeOfM/arcgis/rest/services/AssessorProValGPINRecTransPublish/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' && /^[CEWNS](?!0{10}$)\d{10}$/.test(id)
const query = (id) => ({
  where: ["parcel_id='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  returnCentroid: ['false'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (s) => s?.trim().replace(/\s+/g, ' ').toUpperCase() || ''
const positive = (n) => Number.isSafeInteger(n) && n > 0
const invalid =
  /\b(?:UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PO BOX|P O BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR)\b/
function address(text) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const unit =
    /(?: (?:UNIT |APT |STE |SUITE |# ?))([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = parts.shift()
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre =
    parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post =
    parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.pop()
  const type =
    {
      ROAD: 'Rd',
      STREET: 'St',
      DRIVE: 'Dr',
      LANE: 'Ln',
      AVENUE: 'Ave',
      COURT: 'Ct',
      CIRCLE: 'Cir',
      BOULEVARD: 'Blvd',
      HIGHWAY: 'Hwy',
      PLACE: 'Pl',
      TERRACE: 'Ter',
      PARKWAY: 'Pkwy',
      TURNPIKE: 'Tpke',
      TRAIL: 'Trl',
    }[suffix] ||
    'Rd St Dr Ln Ave Ct Cir Blvd Hwy Pl Ter Pkwy Tpke Trl Way Aly Mews Walk Plz Row Sq Loop Run Pike Path Rdg Park Grv Cres Pt'
      .split(' ')
      .find((t) => t.toUpperCase() === suffix)
  const name = parts.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    invalid.test(name) ||
    parts.some((p) => direction.test(p)) ||
    (unit && (invalid.test(unit[1]) || /^0+$/.test(unit[1])))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    city_name: null,
    county_name: 'Richmond city',
    state_code: 'VA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
function read(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const point = data.features[0].geometry
  if (
    data.spatialReference?.wkid !== 4326 ||
    !point ||
    !(
      point.x > -77.61 &&
      point.x < -77.38 &&
      point.y > 37.44 &&
      point.y < 37.61
    ) ||
    data.features.some(
      (f) => f.geometry?.x !== point.x || f.geometry.y !== point.y,
    )
  )
    throw invalidSourceRecord;
  const location = {
    latitude: point.y,
    longitude: point.x,
    lot: null,
    block: null,
    section: null,
    range: null,
    township: null,
  }
  const rows = data.features.map((f) => f.attributes)
  const r = rows[0],
    site = address(r.prop_street)
  for (const x of rows) {
    if (
      x.parcel_id?.trim() !== id ||
      !positive(x.lrsn) ||
      !positive(x.gisParcelID) ||
      x.lrsn !== r.lrsn ||
      x.gisParcelID !== r.gisParcelID ||
      JSON.stringify(address(x.prop_street)) !== JSON.stringify(site)
    )
      throw invalidSourceRecord;
  }

  const seen = new Set()
  for (const s of rows) {
    if (
      !positive(s.OBJECTID2) ||
      seen.has(s.OBJECTID2) ||
      s.join_parcel_id?.trim() !== id ||
      s.join_lrsn !== s.lrsn ||
      s.ParcelID !== s.gisParcelID ||
      s.join_gisParcelID !== s.gisParcelID
    )
      throw invalidSourceRecord;
    seen.add(s.OBJECTID2)
    if (
      !positive(s.sale_date) ||
      ![4, 5].includes((s.sale_date % 86400000) / 3600000) ||
      s.sale_date > Date.UTC(2024, 9, 22) ||
      (s.sale_price != null &&
        (!Number.isSafeInteger(s.sale_price) || s.sale_price < 0))
    )
      throw invalidSourceRecord;
  }
  const sales = rows
    .sort((a, b) => b.sale_date - a.sale_date || a.OBJECTID2 - b.OBJECTID2)
    .map((s) => {
      // Eastern midnight appears at 04:00 or 05:00 UTC on the same date.
      const item = {
        ownership_transfer_date: new Date(s.sale_date)
          .toISOString()
          .slice(0, 10),
      }
      // Assemblages and multiple-parcel transactions have no allocated price.
      if (
        s.sale_price > 0 &&
        clean(s.val_code_1) === '1 - VALID SALE' &&
        clean(s.val_code_2) === 'VALID, USE IN RATIO ANALYSIS'
      )
        item.purchase_price_amount = s.sale_price
      return item
    })
  return { r, site, sales, location }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeRelationship,
  writeJson,
}) {
  const [c, ...extra] = input.captures.captures,
    req = c?.request,
    q = req?.multiValueQueryString
  const id = q?.where?.[0]?.match(/^parcel_id='([CEWNS]\d{10})'$/)?.[1]
  if (
    !valid(id) ||
    extra.length ||
    c.name !== 'parcel' ||
    c.path !== 'captures/parcel.json' ||
    c.type !== 'json' ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== 6 ||
    Object.entries(query(id)).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    ) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    ) ||
    !input.capture_documents?.parcel
  )
    throw invalidSourceRecord;
  const { r, site, location, sales } = read(
    JSON.parse(await readCapture(c.name)),
    id,
  )
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const source = 'source_http_request'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.parcel,
  )
  async function emit(type, value, rel = type, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    if (rel) await link('property_has_' + rel, 'property', key)
  }
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  const prop = {
    parcel_identifier: r.parcel_id.trim(),
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }

  await emit('property', prop, null)
  await emit('location', location)
  await emit('normalized_address', site, 'address')
  await emit('file', {
    name: 'Richmond City Assessor ProVal Sales History ' + id + '.json',
    original_url,
  })
  // The schema permits one primary sale. Preserve every earlier transfer with source linkage.
  for (const [i, s] of sales.entries())
    await emit(
      'sales_history',
      s,
      i ? null : 'sales_history',
      i ? 'sales_history_' + (i + 1) : 'sales_history',
    )
  await link('sales_history_has_file', 'sales_history', 'file')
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
