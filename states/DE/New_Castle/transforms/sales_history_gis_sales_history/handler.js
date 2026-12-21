const url = 'https://gis.nccde.org/agsserver/rest/services/BaseMaps/PropertySales/MapServer/find'
// Search every published residential sales layer in a single exact parcel request.
const query = (id) => ({
  searchText: [id],
  searchFields: ['PRCLID'],
  contains: ['false'],
  layers: ['0,1,2,3,4,5,6,7,8,9,10,11,12,13,14'],
  returnGeometry: ['true'],
  sr: ['4326'],
  f: ['json'],
})
function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.results) ||
    !data.results.length ||
    data.results.length >= 1000
  )
    throw Error('Missing or incomplete residential sales')
  for (const r of data.results) {
    const a = r.attributes
    if (
      r.foundFieldName !== 'PRCLID' ||
      r.value !== id ||
      a?.PRCLID !== id ||
      a.PARCELID !== id ||
      !Number.isInteger(r.layerId) ||
      r.layerId < 0 ||
      r.layerId > 14 ||
      !/^([0-9]{4}|1982-84) Residential Sales$/.test(r.layerName)
    )
      throw invalidSourceRecord;
  }
  if (!data.results.some((r) => r.attributes.ADDRESS?.trim()))
    throw invalidSourceRecord;
  return data.results
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line) {
  // Hansen may print the unit between house number and street.
  const text = clean(line).replace(/^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/, '$1 $4 $2 $3')
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2])) throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) => direction.test(w) || !/^[-A-Z0-9']+$/.test(w) || /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'DE',
    county_name: 'New Castle',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'record' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    !q ||
    req.body != null
  )
    throw invalidSourceRecord;
  function verify(expected) {
    if (
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
    )
      throw Error('Conflicting record selector')
  }
  const data = JSON.parse(await readCapture('record'))
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + type + '_' + from + '_' + to })
  const source = 'source_http_request_record'
  await writeJson(source, req)
  if (input.capture_documents?.record)
    await link('source_http_request_has_source_document', source, input.capture_documents.record)
  async function entity(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  const id = q.searchText?.[0]
  if (typeof id !== 'string' || !/^\d{10}$/.test(id)) throw invalidSourceRecord;
  verify(query(id))
  const results = record(data, id)
  const deeds = new Map()
  let situs
  for (const r of results) {
    const a = r.attributes
    // Early layers have no ADDRESS column. MAILING_LOCATION is not property evidence.
    if (r.layerId <= 4 && !Object.hasOwn(a, 'ADDRESS'))
      throw invalidSourceRecord;
    if (Object.hasOwn(a, 'ADDRESS')) {
      const site = address(a.ADDRESS)
      if (situs && JSON.stringify(site) !== JSON.stringify(situs))
        throw invalidSourceRecord;
      situs = site
    }
    const stamp = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(a.SALESDTTM)
    if (!stamp) throw Error('Missing transfer date')
    const date = stamp[3] + '-' + stamp[1].padStart(2, '0') + '-' + stamp[2].padStart(2, '0')
    if (
      date < '1982-01-01' ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      !(r.layerName.startsWith('1982-84 ')
        ? /^198[234]$/.test(stamp[3])
        : r.layerName.startsWith(stamp[3] + ' '))
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    const price = clean(a.SALESAMT)
    if (price && price !== 'NULL' && !/^\d+(?:\.\d{1,2})?$/.test(price)) throw invalidSourceRecord;
    if (a.MULTIDEED === 'N' && Number(price) > 0) sale.purchase_price_amount = Number(price)
    // One deed can repeat at several GIS points. Never merge different instruments by date or price.
    const deed =
      /^[A-Z0-9-]+$/.test(clean(a.DEEDBOOK)) &&
      /^[A-Z0-9-]+$/.test(clean(a.DEEDPAGE)) &&
      !['NULL', 'NONE'].includes(clean(a.DEEDBOOK)) &&
      !['NULL', 'NONE'].includes(clean(a.DEEDPAGE))
        ? a.DEEDBOOK + '/' + a.DEEDPAGE
        : 'row-' + deeds.size
    const prior = deeds.get(deed)
    if (prior) {
      if (
        JSON.stringify(prior.sale) !== JSON.stringify(sale) ||
        ['MULTIDEED', 'CURDEED', 'YEAR_BUILT', 'TOT_SQF_L_AREA', 'SALESAMT'].some(
          (k) => a[k] !== prior.row.attributes[k],
        )
      )
        throw invalidSourceRecord;
    } else deeds.set(deed, { sale, row: r })
  }
  if (!situs) throw invalidSourceRecord;
  // The schema has one property-to-sale edge. Historical layers may retain a
  // then-current flag. Use the most recent date and require a unique tie-breaker.
  const sales = [...deeds.values()].sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  )
  const latest = sales.filter((x) => x.sale.ownership_transfer_date === sales[0].sale.ownership_transfer_date)
  const current = latest.length === 1 ? latest : latest.filter((x) => x.row.attributes.CURDEED === 'Y')
  if (current.length !== 1) throw Error('No unique latest transaction')
  const r = current[0].row,
    a = r.attributes
  const property = {
    parcel_identifier: a.PRCLID,
    property_type: 'LandParcel',
    property_usage_type: 'Residential',
    property_legal_description_text: null,
  }
  if (
    /^\d{4}$/.test(a.YEAR_BUILT) &&
    Number(a.YEAR_BUILT) >= 1600 &&
    Number(a.YEAR_BUILT) <= Number(r.layerName.slice(0, 4))
  ) {
    property.property_structure_built_year = Number(a.YEAR_BUILT)
  }
  if (/^[1-9]\d+$/.test(a.TOT_SQF_L_AREA)) property.livable_floor_area = a.TOT_SQF_L_AREA
  await entity('property', property)
  await entity('normalized_address', situs)
  await link('property_has_address', 'property', 'normalized_address')
  const point = r.geometry
  const location = { township: null, range: null, section: null, block: null }
  if (point) {
    if (
      point.spatialReference?.wkid !== 4326 ||
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      point.x <= -76 ||
      point.x >= -75 ||
      point.y < 39 ||
      point.y > 40
    )
      throw Error('Invalid sales point')
    location.latitude = point.y
    location.longitude = point.x
  }
  await entity('location', location)
  await link('property_has_location', 'property', 'location')
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(([key, [v]]) => key + '=' + encodeURIComponent(v))
      .join('&')
  await entity('file', { name: 'New Castle County residential sales', original_url })
  await link('property_has_file', 'property', 'file')
  for (const [i, x] of sales.entries()) {
    const name = 'sales_history_' + i
    await entity('sales_history', x.sale, name)
    if (current[0] === x) {
      await link('sales_history_has_file', name, 'file')
      await link('property_has_sales_history', 'property', name)
    }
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
