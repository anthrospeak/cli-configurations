const tables = ['parcel_report_view', 'cama_rc', 'sales_history', 'deed_history']
const endpoint = 'https://gis.catawbacountync.gov/_ws/v2/ws_ims_attribute_query.php'
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{12}(?:\d{4})?$/.test(id)
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const placeholder =
  /\b(?:UNK|UNKNOWN|NONE|NULL|VACANT|UNASSIGNED|TBD|UNNAMED|UNDEFINED|MULTIPLE|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|TEST|NA|AND|OR|PO BOX|P O BOX)\b/
function site(p, a) {
  const street = clean(p.bldg_no) + ' ' + clean(p.street_name)
  const address = clean(a.prop_address)
  if (!address.startsWith(street + ' ') || placeholder.test(address)) throw invalidSourceRecord;
  const parts =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (ST|AVE|RD|DR|BLVD|CT|CIR|PKWY|TER|WAY|LN|PL|TRL|LOOP|PATH|XING|CV|PT|SQ|RUN|WALK|EXT|TRCE|HWY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(
      street,
    )
  const place =
    /^(?:(?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+) )?([A-Z][A-Z '-]*) NC (\d{5})(?:-(\d{4}))?$/.exec(
      address.slice(street.length + 1),
    )
  if (
    !parts ||
    !place ||
    !/[A-Z]/.test(parts[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(parts[3] + ' ' + place[2]) ||
    /^(?:00000|99999)$/.test(place[3]) ||
    (clean(p.pinc_zip) && clean(p.pinc_zip) !== place[3])
  )
    throw invalidSourceRecord;
  const units = new Set(
    [parts[6], place[1], clean(p.unit_no).replace(/^(?:UNIT |APT |STE |SUITE |#) */, '')].filter(Boolean),
  )
  const unit = [...units][0] || null
  if (units.size > 1 || (unit && (placeholder.test(unit) || !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))))
    throw invalidSourceRecord;
  return {
    street_number: parts[1],
    street_name: parts[3],
    street_pre_directional_text: parts[2] || null,
    street_suffix_type: parts[4][0] + parts[4].slice(1).toLowerCase(),
    street_post_directional_text: parts[5] || null,
    city_name: place[2],
    state_code: 'NC',
    county_name: 'Catawba',
    country_code: 'US',
    route_number: null,
    postal_code: place[3],
    plus_four_postal_code: place[4] || null,
    unit_identifier: unit,
  }
}
function query(table, id) {
  return { table: ['bitek_' + table], fields: ['*'], where: ["where pinc = '" + id + "'"] }
}
function verify(rows, id) {
  if (!valid(id) || rows.parcel_report_view.length !== 1 || rows.cama_rc.length !== 1)
    throw invalidSourceRecord;
  const p = rows.parcel_report_view[0],
    a = rows.cama_rc[0]
  if (!/^[1-9]\d*$/.test(p.account) || p.account !== a.lrk || !/^20\d{2}$/.test(a.tax_year))
    throw Error('Missing or conflicting appraisal identity')
  for (const table of tables) {
    const records = rows[table]
    if (
      !Array.isArray(records) ||
      records.some(
        (r) =>
          r.pinc !== id || ('lrk' in r && r.lrk !== a.lrk) || ('tax_year' in r && r.tax_year !== a.tax_year),
      )
    )
      throw invalidSourceRecord;
  }
  for (const field of ['bldg_value', 'land_value', 'total_value']) {
    if (!/^\d+$/.test(a[field]) || p[field] !== a[field]) throw Error('Conflicting assessment')
  }
  if (clean(p.zoning) !== clean(a.zoning)) throw Error('Conflicting zoning')
  return { p, a, address: site(p, a) }
}
function day(s) {
  if (!s || s <= '1900-01-01') return null
  if (!/^\d{4}-\d\d-\d\d$/.test(s) || new Date(s).toISOString().slice(0, 10) !== s)
    throw invalidSourceRecord;
  return s
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const key = (table) => 'source_http_request_' + table
  const rows = {}
  const caps = input.captures.captures
  const id = caps[0]?.request.multiValueQueryString.where[0].match(/^where pinc = '(\d+)'$/)?.[1]
  if (
    !valid(id) ||
    caps.length !== tables.length ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
  )
    throw invalidSourceRecord;
  for (const { name: cap, request } of caps) {
    const name = tables.find((table) => table.replaceAll('_', '') === cap)
    const q = request.multiValueQueryString
    if (
      !tables.includes(name) ||
      rows[name] ||
      request.method !== 'GET' ||
      request.url !== endpoint ||
      Object.keys(q).length !== 3 ||
      Object.entries(query(name, id)).some(([k, v]) => q[k]?.length !== 1 || q[k][0] !== v[0])
    )
      throw invalidSourceRecord;
    rows[name] = JSON.parse(await readCapture(cap))
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[cap])
  }
  const { p, a, address } = verify(rows, id)
  async function emit(type, data, source = 'parcel_report_view', name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  const property = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.legal) || null,
    property_type: 'LandParcel',
  }
  if (clean(p.subdivnme)) property.subdivision = clean(p.subdivnme)
  const zones = [p.zoning, p.zoning2, p.zoning3].map(clean).filter(Boolean)
  if (zones.length) property.zoning = zones.join(', ')
  if (/^(?:1[6-9]|20)\d\d$/.test(p.yr_built)) property.property_structure_built_year = Number(p.yr_built)

  await emit('property', property)
  await emit('normalized_address', address, 'cama_rc')
  await link('normalized_address_has_source_http_request', 'normalized_address', key('parcel_report_view'))
  await emit('location', {
    township: clean(p.township) || null,
    block: clean(p.block) || null,
    lot: clean(p.lots) || null,
    range: null,
    section: null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  function url(table) {
    return endpoint + '?table=bitek_' + table + '&fields=%2A&where=where%20pinc%20%3D%20%27' + id + '%27'
  }
  const file = await emit('file', {
    name: 'Catawba County parcel ' + id,
    original_url: url('parcel_report_view'),
  })
  await link('property_has_file', 'property', file)
  // A dated deed and a sale in the same book/page describe one transfer.
  // Keep the reported sale date distinct from the deed date and ignore plats.
  const ref = (r) =>
    [r.deed_bk, r.deed_pg].every(
      (x) => typeof x === 'string' && /^[0-9]+[A-Z]?$/.test(x) && !/^0+$/.test(x) && x !== '9999',
    )
      ? r.deed_bk + '/' + r.deed_pg
      : null
  const transfers = [],
    references = new Set(),
    ids = new Set()
  for (const s of rows.sales_history) {
    if (!s.sale_id || ids.has(s.sale_id)) throw Error('Conflicting sale ID')
    ids.add(s.sale_id)
    if (!day(s.sale_date) || s.deed_bk === '9999') continue
    if (ref(s) && references.has(ref(s))) throw Error('Ambiguous sale reference')
    if (ref(s)) references.add(ref(s))
    const data = { ownership_transfer_date: s.sale_date }
    // MULTIPLE SALE can be marked qualified. Never allocate a shared price.
    if (
      ['VALID SALE', 'FORECLOSURE', 'RELATED', 'NOT OPEN MARKET'].includes(clean(s.sale_validity)) &&
      /^[1-9]\d*$/.test(s.sale_price) &&
      Number.isSafeInteger(Number(s.sale_price)) &&
      ref(s)
    )
      data.purchase_price_amount = Number(s.sale_price)
    transfers.push({ data, row: s, source: 'sales_history' })
  }
  if (day(p.sale_date)) {
    const latest = transfers.filter((t) => t.row.sale_date === p.sale_date)
    if (
      !latest.length ||
      transfers.some((t) => t.row.sale_date > p.sale_date) ||
      (Number(p.sale_amount) > 0 && !latest.some((t) => t.row.sale_price === p.sale_amount))
    )
      throw invalidSourceRecord;
  }
  for (const d of rows.deed_history) {
    const same = transfers.find((t) => ref(d) && ref(t.row) === ref(d))
    if (same && same.source === 'deed_history' && day(d.deed_date) && same.row.deed_date !== d.deed_date)
      throw invalidSourceRecord;
    if (
      !ref(d) ||
      !day(d.deed_date) ||
      !['DEED', 'WARRANTY DEED', 'QUITCLAIM DEED', 'QUITCLAIM'].includes(clean(d.deed_type)) ||
      references.has(ref(d))
    )
      continue
    references.add(ref(d))
    transfers.push({ data: { ownership_transfer_date: d.deed_date }, row: d, source: 'deed_history' })
  }
  transfers.sort((a, b) => b.data.ownership_transfer_date.localeCompare(a.data.ownership_transfer_date))
  let index = 0
  for (const { data, row, source } of transfers) {
    const name = await emit('sales_history', data, source, 'sales_history_' + ++index)
    if (index === 1) {
      await link('property_has_sales_history', 'property', name)
      await emit(
        'file',
        { name: 'Catawba County ' + source + ' ' + id, original_url: url(source) },
        source,
        'file_history',
      )
      await link('sales_history_has_file', name, 'file_history')
    }
    if (source === 'sales_history' && ref(row) && rows.deed_history.some((d) => ref(d) === ref(row)))
      await link('sales_history_has_source_http_request', name, key('deed_history'))
  }
  if (!index) throw Error('No supported transfers')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["camacom","camares"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
