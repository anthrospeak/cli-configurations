const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|X+|TEST)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|X+|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|X+|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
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
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}
const endpoint =
  'https://gis4.cama.io/arcgis/rest/services/Highlands/HighlandsCounty_Thematic/MapServer/0/query'
function query(id) {
  if (typeof id !== 'string' || !/^[ACLS]\d{6}[A-Z0-9]{11}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["PARCELNO='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function get(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    r.PARCELNO !== id ||
    r.StrapNum !== id ||
    r.STRAP !== id.slice(5, 7) + id.slice(3, 5) + id.slice(1, 3) + id.slice(7) + id[0]
  )
    throw invalidSourceRecord;
  const zip = clean(r.SiteAddrZip).match(/^(338\d\d)(?:-(\d{4})?)?$/)
  const street = [
    r.SiteAddrStNum,
    r.SiteAddrStPrefix,
    r.SiteAddrStName,
    r.SiteAddrStSuffix,
    r.SiteAddrStSuffixDir,
  ]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const site = address(street, '', r.SiteAddrCity, zip?.[1])
  if (
    !Number.isSafeInteger(r.SiteAddrStNum) ||
    site.street_number !== String(r.SiteAddrStNum) ||
    site.street_name !== upper(r.SiteAddrStName) ||
    upper(site.street_suffix_type) !== upper(r.SiteAddrStSuffix).replace(/^AV$/, 'AVE') ||
    upper(site.street_pre_directional_text) !== upper(r.SiteAddrStPrefix) ||
    upper(site.street_post_directional_text) !== upper(r.SiteAddrStSuffixDir) ||
    (clean(r.FloorNumbe) && clean(r.FloorNumbe) !== '0') ||
    [4, 5].includes(r.DORCd)
  )
    throw invalidSourceRecord;
  return { r, site: { ...site, county_name: 'Highlands', plus_four_postal_code: zip[2] || null } }
}
function history(r) {
  const entries = [],
    seen = new Set()
  for (const i of [1, 2, 3]) {
    const stamp = r['SaleDate' + i],
      book = clean(r['SaleOrBook' + i]),
      page = clean(r['SaleOrPage' + i]),
      price = r['SalePrice' + i],
      code = clean(r['SaleTransactionCode' + i])
    const qualification = clean(r['SaleQualifiedCode' + i]),
      condition = clean(r['SaleVacantImproved' + i])
    const reason = r[i === 2 ? 'vac_impr_SaleReasonCode2' : 'SaleReasonCode' + i]
    if (
      !stamp &&
      !Number(book) &&
      !Number(page) &&
      !price &&
      !code &&
      !qualification &&
      !condition &&
      !clean(r['SaleGrantee' + i]) &&
      !clean(r['SaleGrantor' + i]) &&
      !reason
    )
      continue
    if (
      !stamp ||
      !Number.isSafeInteger(stamp) ||
      stamp % 86400000 !== 0 ||
      !/^\d+$/.test(book) ||
      !/^\d+$/.test(page) ||
      Number(book) <= 0 ||
      Number(page) <= 0 ||
      seen.has(book + '/' + page)
    )
      throw Error('Missing or conflicting recording')
    const date = new Date(stamp).toISOString().slice(0, 10)
    if (
      !/^(18|19|20)\d\d-/.test(date) ||
      ['1899-12-30', '1900-01-01'].includes(date) ||
      (price != null && (!Number.isFinite(price) || price < 0))
    )
      throw invalidSourceRecord;
    seen.add(book + '/' + page)
    // Florida DOR transfer code 05 records the combined sale on each parcel.
    const multi =
      Number(reason) === 5 ||
      Number(qualification) === 5 ||
      /MULTI|BULK|PACKAGE|COMBINED/i.test(
        [code, qualification, reason, r['SaleGrantor' + i], r['SaleGrantee' + i]].join(' '),
      )
    entries.push({
      i,
      book,
      page,
      code,
      date,
      price: !multi && price > 0 ? price : undefined,
      reference: [date, 'OR ' + book + '/' + page, code, qualification, condition, reason].join(
        ' ',
      ),
    })
  }
  return entries
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.PARCELNO
  const expected = query(id)
  const c = input.captures,
    request = c.captures[0]?.request,
    q = request?.multiValueQueryString
  const url =
    endpoint +
    '?where=PARCELNO%3D%27' +
    id +
    '%27&outFields=*&returnGeometry=true&outSR=4326&f=json'
  if (
    c.captures.length !== 1 ||
    c.captures[0].name !== 'parcel' ||
    c.sourceUrl !== url ||
    (c.request_identifier != null && c.request_identifier !== id) ||
    request?.url !== endpoint ||
    request.method !== 'GET' ||
    Object.keys(q || {}).length !== 5 ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const { r, site } = get(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('normalized_address', site)
  const lines = Array.from({ length: 22 }, (_, n) =>
    clean(r[n === 11 ? 'vac_impr_LegalLine12' : 'LegalLine' + (n + 1)]),
  )
  const legal = lines.filter(Boolean).join(' ')
  const use = r.DORCd
  if (!Number.isInteger(use) || use < 0 || use > 99) throw Error('Invalid property use')
  const types = [
    'VacantLand',
    'SingleFamily',
    'MobileHome',
    'MultipleFamily',
    'Condominium',
    'Cooperative',
    'Retirement',
    'MiscellaneousResidential',
    'MultipleFamily',
    'ResidentialCommonElementsAreas',
  ]
  const usage =
    use === 87
      ? 'GovernmentProperty'
      : use === 19
        ? 'OfficeBuilding'
        : use < 10
          ? 'Residential'
          : use < 40
            ? 'Commercial'
            : use < 50
              ? 'Industrial'
              : use < 70
                ? 'Agricultural'
                : undefined
  const subdivision = legal.match(/^(.+?) (?:PB |PER TB |UNREC\b)/)?.[1]
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: types[use] || 'LandParcel',
    property_usage_type: usage,
    structure_form: use === 2 ? 'MobileHome' : undefined,
    build_status:
      r.ParcelVacantImprovedFlag === 'I'
        ? 'Improved'
        : r.ParcelVacantImprovedFlag === 'V'
          ? 'VacantLand'
          : undefined,
    subdivision,
  })
  await link('property_has_address', 'property', 'normalized_address')
  // Legal descriptions use UNIT for subdivision phases. It is not a situs unit.
  await emit('location', {
    section: id.slice(1, 3),
    township: id.slice(3, 5),
    range: id.slice(5, 7),
    lot: legal.match(/\bLOT ([A-Z0-9]+)(?= BLK | \.\d+ ACRES$|$|-LESS\b)/)?.[1] || null,
    block: legal.match(/\bBLK ([A-Z0-9]+)$/)?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  const transfers = history(r)
  await emit('file', {
    name: 'Highlands parcel ' + id + ' ' + transfers.map((t) => t.reference).join(', '),
    original_url: url.replace('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  if (!transfers.length) throw noPublishedTransfer;
  for (const t of transfers) {
    const name = 'sales_history_' + t.i
    await emit(
      'sales_history',
      { ownership_transfer_date: t.date, purchase_price_amount: t.price },
      name,
    )
    if (t === transfers[0]) await link('property_has_sales_history', 'property', name)
    if (t === transfers[0]) await link('sales_history_has_file', name, 'file')
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
