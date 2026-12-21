// Montgomery County, Pennsylvania. Personal noncommercial use only.
// https://propertyrecords.montcopa.org/pt/Forms/HtmlFrame.aspx?mode=content/search/disclaimers/SearchDisclaimer.htm
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, why) {
  if (!ok) throw Error(why)
}
function validate(id) {
  check(
    typeof id === 'string' && /^(?!00|99)\d{12}$/.test(id),
    'Expected a 12-digit Montgomery parcel_id string',
  )
}
function address(line, zip = '') {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 .'-]+?)(?: (?:APT |UNIT |STE |#)([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  check(
    m &&
      !/^9{4,}/.test(m[1]) &&
      !/\b(?:NA|N A|UNK|UNKNOWN|NONE|NULL|UNNAMED|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|NO NAME|NO STREET|MISSING|UNDEFINED|TBD|TBA|VACANT|VARIOUS|MULTIPLE|ADDRESS|REDACTED|TEST|WITHHELD|BOX|AND|OR|X+)\b/.test(
        line,
      ),
    'Invalid property location',
  )
  const [, number, road, unit] = m,
    words = road.split(' ')
  const dir = (x) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix =
    'Ave St Rd Dr Ct Cir Ln Way Ter Blvd Pl Sq Pike Hwy Pkwy Trl Aly Path Run Row Walk Plz Loop Xing Mews'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1))
  check(suffix, 'Unrecognized street suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|BLDG|STE|SUITE|LOT|RD|AVE|STREET|DR|LN|CT|\d+)\b/.test(name) &&
      !words.some(dir) &&
      !/^0+$/.test(unit),
    'Ambiguous street or unit',
  )
  check(!zip || /^1[89]\d{3}(?:-\d{4})?$/.test(zip), 'Invalid situs ZIP')
  return {
    country_code: 'US',
    state_code: 'PA',
    county_name: 'Montgomery',
    city_name: null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
  }
}
const url = 'https://gis.montcopa.org/arcgis/rest/services/Parcels/GIS_BOA_LAND/MapServer/0/query'
const query = (id) => ({
  where: ["PARCEL_NUMBER='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(data, id) {
  validate(id)
  check(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one complete BOA row',
  )
  const r = data.features[0].attributes
  check(
    typeof r.PARCEL_NUMBER === 'string' &&
      clean(r.PARCEL_NUMBER) === id &&
      r.PARCEL === id &&
      clean(r.MUNI_CODE) === id.slice(0, 2),
    'Conflicting BOA parcel',
  )
  check(clean(r.CLASS) === 'R' && clean(r.LAND_USE) === '1101', 'Expected single family')
  const parts = [
    'LOC_NO',
    'LOC_ADD',
    'LOC_DIR',
    'LOC_STR',
    'LOC_SUF',
    'LOC_SUF2',
    'LOC_UNITDESC',
    'LOC_UNITNO',
    'LOCATION1',
    'LOCATION2',
    'LOC_ZIP1_ZIP2',
  ]
  check(
    parts.every((k) => Object.hasOwn(r, k)) &&
      Number.isSafeInteger(r.LOC_NO) &&
      r.LOC_NO > 0 &&
      !clean(r.LOC_ADD) &&
      !clean(r.LOCATION2),
    'Incomplete or ambiguous BOA situs',
  )
  const line = clean(r.LOCATION1),
    unit = clean(r.LOC_UNITNO),
    kind = clean(r.LOC_UNITDESC)
  check(
    !!kind === !!unit &&
      line === clean([r.LOC_NO, r.LOC_DIR, r.LOC_STR, r.LOC_SUF, r.LOC_SUF2, kind, unit].join(' ')),
    'Disagreeing address components',
  )
  // UNIT is a tax-map subidentifier. Only LOC_UNITNO describes the property unit.
  const site = address(line, clean(r.LOC_ZIP1_ZIP2))
  check(
    site.street_name === clean(r.LOC_STR) &&
      site.street_suffix_type.toUpperCase() === clean(r.LOC_SUF) &&
      (site.unit_identifier || '') === unit &&
      (site.street_pre_directional_text || '') === clean(r.LOC_DIR) &&
      (site.street_post_directional_text || '') === clean(r.LOC_SUF2),
    'Inconsistent location',
  )
  const legal = clean([r.LEGAL1, r.LEGAL2, r.LEGAL3].join(' '))
  const book = clean(r.DEED_BOOK),
    page = clean(r.DEED_PAGE)
  for (const f of ['DEED_BOOK', 'DEED_PAGE'])
    check(
      !clean(r[f]) || (typeof r[f] === 'string' && /^[A-Z0-9.]+$/.test(clean(r[f]))),
      'Invalid deed identifier',
    )
  const countQuery =
    r.CONSIDERATION > 0 && book && page && !/^0+$/.test(book) && !/^0+$/.test(page)
      ? {
          where: ["DEED_BOOK='" + book + "' AND DEED_PAGE='" + page + "'"],
          returnCountOnly: ['true'],
          f: ['json'],
        }
      : null
  return { r, site, legal, book, page, countQuery }
}
function count(data) {
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      Number.isSafeInteger(data.count) &&
      data.count >= 1,
    'Cannot verify deed count',
  )
  return data.count
}
function calendar(iso) {
  check(
    /^\d{4}-\d\d-\d\d$/.test(iso) &&
      iso > '1900-01-01' &&
      iso !== '1970-01-01' &&
      new Date(iso).toISOString().slice(0, 10) === iso &&
      Date.parse(iso) <= Date.now(),
    'Invalid sale date',
  )
  return iso
}
function singleParcel(text) {
  return !/\b(?:MULTI[ -]?(?:PLE[ -]?)?(?:PARCELS?|LOTS?)|(?:[2-9]|\d{2,}|TWO|THREE|FOUR|SEVERAL|OTHER|ADDITIONAL) PARCELS?|BULK|BUNDLE|ET AL PARCELS|PACKAGE SALE|WITH (?:PARCEL|PIN)|INCLUDES (?:PARCEL|PIN)|COMBINED SALE|PORTFOLIO)\b/i.test(
    text,
  )
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function add(type, key, data, ...sources) {
    await writeJson(key, data)
    for (const name of sources)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  }
  async function evidence(key, q) {
    const found = caps.filter((c) => c.name === key),
      req = found[0]?.request,
      actual = req?.multiValueQueryString
    check(
      found.length === 1 &&
        req?.url === url &&
        req.method === 'GET' &&
        Object.keys(req).length === 3 &&
        actual &&
        Object.keys(actual).length === Object.keys(q).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents?.[key],
      'Unexpected request ' + key,
    )
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents[key])
    const encoded = Object.entries(q)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'))
      .join('&')
    await add(
      'file',
      'file_' + key,
      { name: 'Montgomery PA ' + id + ' ' + key, original_url: url + '?' + encoded },
      key,
    )
  }
  const data = JSON.parse(await readCapture('parcel'))
  const id = clean(data.features?.[0]?.attributes?.PARCEL_NUMBER)
  const { r, site, legal, book, page, countQuery } = parcel(data, id)
  check(caps.length === (countQuery ? 2 : 1), 'Unexpected GIS evidence')
  await evidence('parcel', query(id))
  const lotId = clean(r.LOT_NO),
    block = clean(r.BLOCK),
    source = 'parcel',
    propertySources = [source]
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Conflicting input identifiers',
  )
  check(
    !/\b(?:CONFIDENTIAL|NOT PROVIDED|ADDRESS UNKNOWN|PROTECTED)\b/.test(site.street_name),
    'Nonpublic or placeholder address',
  )
  check(
    !/\b(?:CONDO|CONDOMINIUM|UNIT|APT|SUITE)\b/i.test(legal) || site.unit_identifier,
    'Missing unit',
  )
  for (const m of legal.matchAll(/\b(?:UNIT|APT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g))
    check(m[1] === site.unit_identifier, 'Conflicting unit')
  const property = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    property_legal_description_text: legal || null,
  }
  if (clean(r.ZONING)) property.zoning = clean(r.ZONING)
  if (clean(r.SUBDIVISION)) property.subdivision = clean(r.SUBDIVISION)
  await add('property', 'property', property, ...propertySources)
  await add('normalized_address', 'normalized_address', site, source)
  await link('property_has_address', 'property', 'normalized_address')
  {
    await add(
      'location',
      'location',
      { block: block || null, lot: lotId || null, township: null, range: null, section: null },
      ...propertySources,
    )
    await link('property_has_location', 'property', 'location')
  }
  const raw = clean(r.SALE_DATE)
  check(/^\d\d\/\d\d\/\d{4}$/.test(raw), 'Missing sale date')
  const iso = calendar(raw.slice(6) + '-' + raw.slice(0, 2) + '-' + raw.slice(3, 5))
  check(Date.parse(iso) === r.SALE_DATE_1, 'Inconsistent transfer dates')
  const facts = { ownership_transfer_date: iso }
  const salesKey = source,
    saleSources = [source]
  check(
    r.CONSIDERATION == null || (Number.isSafeInteger(r.CONSIDERATION) && r.CONSIDERATION >= 0),
    'Invalid consideration',
  )
  if (countQuery) {
    await evidence('deedcount', countQuery)
    saleSources.push('deedcount')
    if (count(JSON.parse(await readCapture('deedcount'))) === 1 && singleParcel(legal))
      facts.purchase_price_amount = r.CONSIDERATION
  }
  const sales = [{ facts, book, page }]

  for (const [i, sale] of sales.entries()) {
    const key = 'sales_history_' + i
    await add('sales_history', key, sale.facts, ...saleSources)
    if (!i) await link('property_has_sales_history', 'property', key)
    if (!i) await link('sales_history_has_file', key, 'file_' + salesKey)
  }
  for (const c of caps) await link('property_has_file', 'property', 'file_' + c.name)
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
