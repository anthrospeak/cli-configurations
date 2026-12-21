const layer =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (typeof id !== 'string' || !/^\d{2}-\d{2}-\d{2}-\d{6}-\d{3}-\d{2}$/.test(id))
    throw invalidSourceRecord;
  return "CO_NO=20 AND PARCEL_ID='" + id + "'"
}
function address(line, extra, city, postal) {
  const m = upper(line)
    .replace(/\./g, '')
    .match(
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
    )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !/^3[2-4]\d{3}$/.test(clean(postal)) ||
    (clean(extra) && !unit) ||
    (m[6] && unit && m[6] !== unit)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: 'FL',
    country_code: 'US',
  }
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    r.CO_NO !== 20 ||
    r.PARCEL_ID !== id ||
    clean(r.PARCELNO) !== id ||
    r.FILE_T !== 'R' ||
    !Number.isInteger(r.ASMNT_YR) ||
    r.ASMNT_YR < 1900
  )
    throw invalidSourceRecord;
  return {
    r,
    site: { ...address(r.PHY_ADDR1, r.PHY_ADDR2, r.PHY_CITY, r.PHY_ZIPCD), county_name: 'Clay' },
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('roll')),
    id = data.features?.[0]?.attributes?.PARCEL_ID
  const request = input.captures.captures[0]?.request,
    q = request?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    input.captures.captures[0].name !== 'roll' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    Object.keys(q || {}).length !== 4 ||
    Object.entries({ where: where(id), outFields: '*', returnGeometry: 'false', f: 'json' }).some(
      ([k, v]) => q[k]?.length !== 1 || q[k][0] !== v,
    )
  )
    throw invalidSourceRecord;
  const { r, site } = record(data, id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.roll,
  )
  await emit('normalized_address', site)
  const legal = clean(r.S_LEGAL) || null
  const home = r.DOR_UC === '001',
    mobile = r.DOR_UC === '002'
  const built =
    Number.isInteger(r.ACT_YR_BLT) && r.ACT_YR_BLT >= 1700 && r.ACT_YR_BLT <= r.ASMNT_YR
      ? r.ACT_YR_BLT
      : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: home ? 'SingleFamily' : mobile ? 'MobileHome' : 'LandParcel',
    property_legal_description_text: legal,
    property_usage_type: home || mobile ? 'Residential' : undefined,
    property_structure_built_year: built,
    structure_form: mobile ? 'MobileHome' : undefined,
    number_of_units: r.NO_RES_UNT > 0 ? r.NO_RES_UNT : undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: clean(r.TWN) || null,
    range: clean(r.RNG) || null,
    section: clean(r.SEC) || null,
    lot: /^(?:LT|LOT) ([A-Z0-9]+) (?!(?:&|AND|THRU|TO|,|-))/i.exec(legal || '')?.[1] || null,
    block: /\b(?:BLK|BLOCK) ([A-Z0-9]+)\b/i.exec(legal || '')?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  let primary
  const refs = []
  const seen = new Set()
  for (const i of [1, 2]) {
    const price = r['SALE_PRC' + i],
      year = r['SALE_YR' + i],
      mo = clean(r['SALE_MO' + i]),
      book = clean(r['OR_BOOK' + i]),
      page = clean(r['OR_PAGE' + i]),
      instrument = clean(r['CLERK_NO' + i])
    if (!price && !year && !mo && !book && !page && !instrument) continue
    if (
      clean(r['M_PAR_SAL' + i]) ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isInteger(year) ||
      year < 1800 ||
      year > r.ASMNT_YR ||
      !/^(0[1-9]|1[0-2])$/.test(mo) ||
      !(instrument || (book && page))
    )
      throw invalidSourceRecord;
    const key = instrument || book + '/' + page
    if (seen.has(key)) throw Error('Duplicate recorded sale')
    const name = 'sales_history_' + i
    // The roll supplies a month only. Never synthesize a transfer day.
    await emit('sales_history', { ownership_transfer_date: null, purchase_price_amount: price }, name)
    if (!seen.size) await link('property_has_sales_history', 'property', name)
    refs.push(
      year +
        '-' +
        mo +
        (book && page ? ' OR ' + book + '/' + page : '') +
        (instrument ? ' CFN ' + instrument : ''),
    )
    if (!seen.size) primary = name
    seen.add(key)
  }
  await emit('file', {
    name: 'Clay assessment roll ' + r.ASMNT_YR + ' ' + id + ' sales ' + refs.join(', '),
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  if (!seen.size) throw Error('No published roll sale')
  await link('sales_history_has_file', primary, 'file')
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
