const url =
  'https://services1.arcgis.com/YuFpgTDhSxjvnQtm/ArcGIS/rest/services/Parcel_Area_Update_Test/FeatureServer/0/query'
const validID = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{2}-[A-Z0-9]{4}\.\d{7}$/.test(id)
const upper = (v) => clean(v).toUpperCase()
function address(line, zip, city, unit = null) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (RD|AVE|LN|ST|DR|CT|TRL|BLVD|WAY|PKWY|PL|CIR|RUN|PASS|XING|RDG|CV|PATH|TER|SQ|PT|WALK|LOOP|TRCE|PARK|HL|GRV|GLN)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(
      upper(line),
    )
  if (
    !match ||
    !/^[A-Z0-9]/.test(match[3]) ||
    /\b(UNK|UNKNOWN|NONE|UNASSIGNED|NULL|TBD|VACANT|TEST|NA|NOT ASSIGNED|NO ADDRESS|UNNAMED|ADDRESS PENDING|N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE)\b/.test(
      match[3],
    ) ||
    !/^\d{5}(?:-\d{4})?$/.test(zip) ||
    /^00000/.test(zip)
  )
    throw invalidSourceRecord;
  const [, number, pre, name, suffix, post, printed] = match
  if (unit && printed && unit !== printed) throw invalidSourceRecord;
  unit = unit || printed || null
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^(0+|NONE|TBD|UNK|NULL|NA|UNKNOWN)$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    city_name: city,
    county_name: 'St. Charles',
    state_code: 'MO',
    country_code: 'US',
  }
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function query(id) {
  return {
    where: ["Parcel_ID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    !validID(id) ||
    a?.Parcel_ID !== id ||
    !/^[A-Z0-9]{10}$/.test(a.Account) ||
    a.Parcel_Status !== '01'
  )
    throw invalidSourceRecord;
  if (
    a.ParcelReport &&
    ![
      'https://lookups.sccmo.org/assessor/details/' + a.Account,
      'https://lookups.sccmo.org/assessor/details/' + a.Account + '/1',
    ].includes(a.ParcelReport)
  )
    throw Error('Parcel report account conflict')
  if (a.Sketch && !a.Sketch.endsWith('/' + a.Account + '/1'))
    throw Error('Sketch account conflict')
  const legal = upper(a.Legal),
    lot = upper(a.LotNumber)
  const line = upper(a.SiteAddress)
  if (
    !upper(a.SitusNumber) ||
    !upper(a.SitusName) ||
    line !== upper(a.SitusNumber) + ' ' + upper(a.SitusName) ||
    !/^63[0-3]\d{2}$/.test(clean(a.SitusZip))
  )
    throw Error('Incomplete or conflicting situs')
  const units = [...legal.matchAll(/\bUNIT +#?([A-Z0-9-]+)\b/g)]
  const condo = /\bCONDO(?:MINIUM)?S?\b/.test(
    legal + ' ' + upper(a.Subdivision),
  )
  const unit = units[0]?.[1] || null
  // A legal unit must be explicit, singular and corroborated by the assessor's
  // unit/lot field. Never substitute a mailing apartment for that identifier.
  if (
    units.length > 1 ||
    (unit &&
      (unit !== lot ||
        (!legal.endsWith('UNIT ' + unit) &&
          !legal.endsWith('UNIT #' + unit)))) ||
    (!unit && /\bUNITS?\b/.test(legal))
  )
    throw invalidSourceRecord;
  const site = address(line, clean(a.SitusZip), null, unit)
  if (condo && !site.unit_identifier) throw invalidSourceRecord;
  const muni = /^(?:CITY|VILLAGE|TOWN) OF ([A-Z .'-]+)$/.exec(
    upper(a.Municipality),
  )
  if (muni) site.municipality_name = muni[1]
  return { a, site, legal, lot, condo }
}

const title = 'St. Charles County Parcel Area Update Test (March 2026 snapshot)'
async function writer(ctx, request, title) {
  const { input, writeJson, writeRelationship } = ctx
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const attach = async (type, value, name = type) => {
    await emit(type, value, name)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    )
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  await emit('file', {
    name: title,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  return { link, emit, attach }
}

function transfers(a, legal) {
  const rows = []
  for (let i = 1; i <= 4; i++) {
    const stamp = a['SaleDate' + i],
      price = a['SalePrice' + i],
      bookPage = clean(a['BookPage' + i])
    if (stamp == null && !bookPage && !price) continue
    let day = null
    if (stamp != null) {
      if (
        !Number.isSafeInteger(stamp) ||
        stamp % 86400000 !== 0 ||
        stamp > Date.now() ||
        stamp < Date.parse('1800-01-01')
      )
        throw invalidSourceRecord;
      day = new Date(stamp).toISOString().slice(0, 10)
      // Older imports cluster on the first of each month through November
      // 1999, especially 1980-01-01. Do not assert day-level precision.
      if (day === '1899-12-30' || (day < '1999-12-01' && day.endsWith('-01')))
        day = null
    }
    if (price != null && (!Number.isFinite(price) || price < 0))
      throw invalidSourceRecord;
    const value = { ownership_transfer_date: day }
    // The feed uses zeros on no-price rows. Do not allocate nominal or
    // identified combined consideration across the properties involved.
    const multi =
      /\b(?:LOTS|MULTIPLE|MULTI[- ]?PARCEL|OTHER PARCELS|ET AL)\b|\bLOT +\S+ *(?:&|,|AND |THRU |TO )/.test(
        legal,
      )
    if (price > 1 && !multi && !/MULTI|COMBIN/.test(upper(a['SaleCode' + i])))
      value.purchase_price_amount = price
    const parts = /^(\d+)-(\d+)$/.exec(bookPage)
    const deed =
      parts && +parts[1] && +parts[2]
        ? { book: parts[1], page: parts[2] }
        : null
    rows.push({
      i,
      value: day || value.purchase_price_amount ? value : null,
      deed,
      stamp,
    })
  }
  return rows.sort(
    (l, r) => (r.stamp ?? -Infinity) - (l.stamp ?? -Infinity) || l.i - r.i,
  )
}
function point(x, y) {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x <= -91.1 ||
    x >= -90.05 ||
    y <= 38.45 ||
    y >= 39.05
  )
    throw Error('Invalid parcel coordinate')
  return { longitude: x, latitude: y }
}
async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const caps = input.captures.captures,
    request = caps[0]?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.Parcel_ID
  const q = request?.multiValueQueryString,
    expected = query(id)
  if (
    caps.length !== 1 ||
    caps[0].name !== 'source' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw Error('Parcel request does not match evidence')
  const { a, site, legal, lot, condo } = record(data, id)
  const rows = transfers(a, legal)
  const references = new Set()
  for (const row of rows)
    if (row.deed) {
      const ref = row.deed.book + '-' + row.deed.page
      if (references.has(ref))
        throw Error('Duplicate or conflicting instrument')
      references.add(ref)
    }
  const kind = upper(a.PropType)
  const single = kind === 'SINGLE FAMILY RESIDENCE (R)',
    vacant = /^VACANT /.test(kind)
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: condo
      ? 'Condominium'
      : single
        ? 'SingleFamily'
        : vacant
          ? 'VacantLand'
          : site.unit_identifier
            ? 'Unit'
            : 'LandParcel',
  }
  if (condo) prop.ownership_estate_type = 'Condominium'
  if (kind.endsWith('(R)')) prop.property_usage_type = 'Residential'
  if (kind.endsWith('(C)')) prop.property_usage_type = 'Commercial'
  if (kind.endsWith('(A)')) prop.property_usage_type = 'Agricultural'
  if (clean(a.Subdivision)) prop.subdivision = clean(a.Subdivision)
  if (clean(a.YearBuilt) && clean(a.YearBuilt) !== '0') {
    if (
      !/^(?:17|18|19|20)\d\d$/.test(a.YearBuilt) ||
      +a.YearBuilt > new Date().getUTCFullYear() + 1 ||
      vacant
    )
      throw invalidSourceRecord;
    prop.property_structure_built_year = +a.YearBuilt
    prop.build_status = 'Improved'
  } else if (vacant) prop.build_status = 'VacantLand'
  if (Number.isSafeInteger(a.TotalArea) && a.TotalArea >= 10)
    prop.total_area = String(a.TotalArea)
  const m = /^https?:\/\/maps\.google\.com\/maps\?q=([\d.]+),(-[\d.]+)$/.exec(
    clean(a.Glink),
  )
  const pt = m ? point(Number(m[2]), Number(m[1])) : null
  const location = {
    township: null,
    range: null,
    section: /\bSEC(?:TION)? +(\d+)\b/.exec(legal)?.[1] || null,
    block: /\b(?:BLK|BLOCK) +([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    ...pt,
  }
  const explicitLot = /\bLOT +([A-Z0-9-]+)\b/.exec(legal)?.[1]
  if (explicitLot && lot === explicitLot && !site.unit_identifier)
    location.lot = lot
  const { emit, attach, link } = await writer(ctx, request, title)
  await emit('property', prop)
  await attach('normalized_address', site)
  await attach('location', location)
  await link('property_has_file', 'property', 'file')

  const supported = rows.filter((r) => r.value)
  if (!supported.length) throw Error('No supported transfer for this parcel')
  for (const [n, row] of supported.entries()) {
    const name = await emit(
      'sales_history',
      row.value,
      'sales_history_' + row.i,
    )
    // Sales History permits a single primary transfer. All rows retain
    // their own source links, including the earlier transfers.
    if (n === 0) await link('property_has_sales_history', 'property', name)
    if (n === 0) await link('sales_history_has_file', name, 'file')
  }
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
