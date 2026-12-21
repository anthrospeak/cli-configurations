const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
const valid = (id) => typeof id === 'string' && /^(?!0+ ?0+$)\d{3}[ A-Z0-9]\d{3}[A-Z0-9]{0,5}$/.test(id)
function address(value, unit = '') {
  const line = upper(value)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]+?) (RD|ST|AV|AVE|BLVD|LN|CT|HWY|WAY|TRL|CIR|DR|PT|TER|PL|PKWY|LOOP|XING|PATH|RUN|CV|EXT|TRCE|ALY|BND|RIDGE|RDG|SQ|WALK)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const extra = upper(unit).replace(/^(?:APT |UNIT |STE |SUITE |#)\s*/, '')
  if (
    !m ||
    /^99999/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:PO BOX|P O BOX|UNKNOWN|NONE|NULL|NA|UNNAMED|UNASSIGNED|UNAVAILABLE|TBD|TBA|UNK|N A|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|MULTIPLE|MISSING|UNDEFINED|REDACTED|PENDING|VACANT|VARIOUS|UNDETERMINED|TEST|INVALID)\b/.test(
      line + ' ' + extra,
    ) ||
    /\b(?:APT|STE|SUITE|UNIT|BLDG|LOT|OR|AND|\d+)\b/.test(m[3]) ||
    (m[6] && extra && m[6] !== extra) ||
    (clean(unit) && !extra) ||
    ((extra || m[6]) && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(extra || m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: m[3],
    street_pre_directional_text: m[2] || null,
    street_post_directional_text: m[5] || null,
    street_suffix_type: { AV: 'Ave', RIDGE: 'Rdg' }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase(),
    unit_identifier: extra || m[6] || null,
    city_name: null,
    county_name: 'Rowan',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
const url = 'https://gis.rowancountync.gov/arcgis/rest/services/Public/RowanTaxParcels/MapServer/0/query'
const query = (id) => ({
  where: ["PARCEL_ID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (p?.PARCEL_ID !== id || !p.PROP_ADDRESS || upper(p.ST_SUFFIX))
    throw invalidSourceRecord;
  const site = address(p.PROP_ADDRESS, p.UNIT)
  for (const [v, expected] of [
    [p.PHYSADDR, site.street_number],
    [p.ST, site.street_number],
    [p.ST_NAME, site.street_name],
    [p.PHYSSTREET, site.street_name],
    [p.PREDIR, site.street_pre_directional_text],
    [p.SUFDIR, site.street_post_directional_text],
    [p.ST_TYPE, site.street_suffix_type],
  ]) {
    if (upper(v).replace(/^AV$/, 'AVE') !== upper(expected))
      throw Error('Conflicting Rowan street fields')
  }
  return { p, site }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const docs = input.captures.captures,
    request = docs[0]?.request,
    q = request?.multiValueQueryString
  const id = /^PARCEL_ID='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    docs.length !== 1 ||
    docs[0].name !== 'parcel' ||
    request.url !== url ||
    request.method !== 'GET' ||
    !valid(id) ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k])) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { p, site } = parcel(data, id)
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', site)
  const legal = clean(p.LEG_DESC)
  await put('property', {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
    ...(p.IMP_FMV > 0 ? { build_status: 'Improved' } : {}),
  })
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    township: clean(p.TOWNSHIP) || null,
    lot: /\b(?:LOT |L(?=\d))([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    block: /\bBLK ([A-Z0-9-]+)/.exec(legal)?.[1] || null,
    section: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Rowan County GIS parcel ' + id,
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_has_file', 'property', 'file')

  const date =
    Number.isSafeInteger(p.DATESOLD) && p.DATESOLD
      ? new Date(p.DATESOLD).toISOString().slice(0, 10)
      : null
  if (date && date > '1900-01-01' && date < '2100-01-01' && !['SPL', 'PT'].includes(p.SALEINST)) {
    if (p.DEEDYEAR && p.DEEDYEAR !== Number(date.slice(0, 4))) throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    if (
      p.SALE_AMT > 0 &&
      Number.isFinite(p.SALE_AMT) &&
      ['WD', 'SPWD', 'SALE'].includes(p.SALEINST) &&
      ['', '$', 'D', 'V', '1'].includes(clean(p.QUALCODE))
    )
      sale.purchase_price_amount = p.SALE_AMT
    await put('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    await link('sales_history_has_file', 'sales_history', 'file')
  } else throw Error('Missing sale date')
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
