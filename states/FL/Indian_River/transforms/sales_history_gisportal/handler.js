const layer =
  'https://gisportal.ircgov.com/server3/rest/services/IRCPA/Parcels_MS/MapServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{14}\.\d$/.test(id))
    throw invalidSourceRecord;
  return "PP_PIN='" + id + "'"
}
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
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    r.PP_PIN !== id ||
    !Number.isSafeInteger(r.NEW_PROP_ID) ||
    r.NEW_PROP_ID < 1 ||
    [r.LINK_TO_PA, r.LINK_TO_PA2].some((v) => v && !v.endsWith('&KeyValue=' + id))
  )
    throw invalidSourceRecord;
  const street = upper([r.AD_FROM, r.AD_PREDIR, r.AD_STNAME].filter(Boolean).join(' '))
  const line = upper(r.SITE_ADDR)
  const unit = upper(r.AD_UNIT).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '')
  if (
    !street ||
    !line ||
    !r.AD_FROM ||
    !r.AD_STNAME ||
    (line !== street &&
      (!unit ||
        ![' ', ' #', ' # ', ' UNIT ', ' APT ', ' STE '].some((s) => line === street + s + unit)))
  )
    throw invalidSourceRecord;
  const zip = /^(329\d\d)(?:-(\d{4}))?$/.exec(clean(r.AD_ZIP))
  if (!zip) throw Error('Missing or invalid Indian River ZIP')
  const site = address(street, unit ? 'UNIT ' + unit : '', r.AD_CITY, zip[1])
  if (/^04/.test(r.PROPUSE_CD) && !unit) throw invalidSourceRecord;
  if (
    !Number.isInteger(r.SALE_YEAR) ||
    r.SALE_YEAR < 1800 ||
    !Number.isInteger(r.SALE_MONTH) ||
    r.SALE_MONTH < 1 ||
    r.SALE_MONTH > 12 ||
    !Number.isFinite(r.SALE_PRICE) ||
    r.SALE_PRICE <= 0 ||
    !Number.isSafeInteger(r.UPD_DATE) ||
    Date.UTC(r.SALE_YEAR, r.SALE_MONTH - 1, 1) > r.UPD_DATE
  )
    throw invalidSourceRecord;
  return {
    r,
    site: { ...site, county_name: 'Indian River', plus_four_postal_code: zip[2] || null },
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('roll')),
    id = data.features?.[0]?.attributes?.PP_PIN
  const request = input.captures.captures[0]?.request,
    q = request?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    input.captures.captures[0].name !== 'roll' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    Object.keys(q || {}).length !== 4 ||
    Object.entries({ where: where(id), outFields: '*', returnGeometry: 'false', f: 'json' }).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k]?.length !== 1 || q[k][0] !== v,
    )
  )
    throw invalidSourceRecord;
  const expectedURL =
    layer +
    '?where=' +
    encodeURIComponent(where(id)).replaceAll("'", '%27').replaceAll('%20', '+') +
    '&outFields=*&returnGeometry=false&f=json'
  if (input.captures.sourceUrl !== expectedURL || (input.captures.request_identifier != null && input.captures.request_identifier !== id))
    throw invalidSourceRecord;
  const { r, site } = record(data, id)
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
    input.capture_documents.roll,
  )
  await emit('normalized_address', site)

  const use = /^\d{4}$/.test(r.PROPUSE_CD) ? '0' + r.PROPUSE_CD.slice(0, 2) : ''
  const residential = {
    '000': 'VacantLand',
    '001': 'SingleFamily',
    '002': 'MobileHome',
    '003': 'MultipleFamily',
    '004': 'Condominium',
    '005': 'Cooperative',
    '006': 'Retirement',
    '007': 'MiscellaneousResidential',
    '008': 'MultipleFamily',
    '009': 'ResidentialCommonElementsAreas',
  }
  // The local 0401 description explicitly identifies a single family structure.
  const propertyType = /^Single Family\b/i.test(r.DOR_DESC)
    ? 'SingleFamily'
    : residential[use] || 'LandParcel'
  const usage = /^08[1-9]$/.test(use)
    ? 'GovernmentProperty'
    : /^05[4-9]$/.test(use)
      ? 'TimberLand'
      : residential[use]
        ? 'Residential'
        : /^06[0-5]$/.test(use)
          ? 'GrazingLand'
          : /^0[5-6]\d$/.test(use)
            ? 'Agricultural'
            : /^0[1-3]\d$/.test(use)
              ? 'Commercial'
              : /^04\d$/.test(use)
                ? 'Industrial'
                : undefined
  const year = (value) =>
    Number.isInteger(value) && value >= 1700 && value <= new Date(r.UPD_DATE).getUTCFullYear()
      ? value
      : undefined
  const built = year(r.ACT_YEAR)
  const units = Number.isInteger(r.RES_UNITS) && r.RES_UNITS > 0 ? r.RES_UNITS : undefined
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: propertyType,
    ownership_estate_type: /\bCondominium\b/i.test(r.DOR_DESC)
      ? 'Condominium'
      : /\bCooperative\b/i.test(r.DOR_DESC)
        ? 'Cooperative'
        : undefined,

    property_usage_type: usage,
    subdivision: clean(r.SUBDIV_NME) || undefined,
    property_structure_built_year: built,
    property_effective_built_year: year(r.EFF_YEAR),

    structure_form: use === '002' ? 'MobileHome' : undefined,
    number_of_units: units,
    number_of_units_type: [undefined, 'One', 'Two', 'Three', 'Four'][units],
    build_status: built ? 'Improved' : use === '000' ? 'VacantLand' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', { township: null, range: null, section: null, lot: null, block: null })
  await link('property_has_location', 'property', 'location')
  // Only the year and month are published. Preserve both in the file reference.
  await emit('file', {
    name:
      'Indian River parcel ' +
      id +
      ' sale ' +
      r.SALE_YEAR +
      '-' +
      String(r.SALE_MONTH).padStart(2, '0'),
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('sales_history', {
    ownership_transfer_date: null,
    purchase_price_amount: r.SALE_PRICE,
  })
  await link('property_has_sales_history', 'property', 'sales_history')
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
