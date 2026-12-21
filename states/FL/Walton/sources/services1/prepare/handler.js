const layer =
  'https://services1.arcgis.com/TaXHPwWfIMuzJ7Ov/arcgis/rest/services/CitizenServe/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (typeof id !== 'string' || !/^(?:0[1-9]|[12]\d|3[0-6])\d[NS]\d{2}[A-Z0-9]{12}$/.test(id))
    throw Error('Expected Walton parcel number')
  return "GIS_FIG='" + id + "'"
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
    /^(?:0+|NONE|NA|TBD|UNKNOWN)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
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
    throw Error('Missing or ambiguous Florida site')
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

// CitizenServe publishes one feature per address, including vacant records
// and multiple points on some parcels. There is no selector for picking a point.
function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one Walton GIS address point')
  const r = data.features[0].attributes
  const printed = id.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$1-$2-$3-$4-$5-$6')
  if (r.GIS_FIG !== id || r.PARCELNO !== printed || !Number.isSafeInteger(r.OBJECTID))
    throw Error('Conflicting Walton GIS parcel')
  const line = [r.AddrNum, r.RoadPreDir, r.RoadName, r.RoadType, r.RoadPostDir]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  const city = upper(r.Municipality)
  if (
    !Number.isSafeInteger(r.AddrNum) ||
    r.AddrNum <= 0 ||
    !upper(r.RoadName) ||
    !upper(r.RoadType) ||
    !/^32[45]\d{2}$/.test(r.ZipCode) ||
    upper(r.ShortAddress) !== line ||
    upper(r.FullAddr).replace(/ +,/g, ',') !== line + ', ' + city + ' ' + r.ZipCode ||
    /\b(?:CONDO(?:MINIUM)?|MULTI.?FAMILY|APARTMENT|UNIT|APT|SUITE)\b/i.test(
      [r.USEDESC, r.LEGAL1, r.LEGAL2, r.LEGAL3, r.AddressType].join(' '),
    )
  )
    throw Error('Unresolved Walton GIS street or unit')
  const site = address(line, '', city, r.ZipCode)
  if (
    site.street_number !== String(r.AddrNum) ||
    site.street_name !== upper(r.RoadName) ||
    (site.street_pre_directional_text || '') !== upper(r.RoadPreDir) ||
    (site.street_post_directional_text || '') !== upper(r.RoadPostDir) ||
    site.unit_identifier
  )
    throw Error('Ambiguous GIS street components')
  const sale = clean(r.SALEDATE),
    book = clean(r.SALEBOOK),
    page = clean(r.SALEPAGE)
  if (
    (sale || book || page) &&
    (!/^\d{4}-\d\d-\d\d$/.test(sale) ||
      !Number.isFinite(Date.parse(sale)) ||
      new Date(sale).toISOString().slice(0, 10) !== sale ||
      sale < '1800-01-01' ||
      sale === '1899-12-30' ||
      sale === '1900-01-01' ||
      sale > '2100-12-31' ||
      !/^[1-9]\d*$/.test(book.replace(/^0+/, '')) ||
      !/^[1-9]\d*$/.test(page.replace(/^0+/, '')))
  )
    throw Error('Incomplete Walton GIS sale')
  return { r, site: { ...site, county_name: 'Walton' }, sale, book, page }
}
async function acquireParcel({ input, tools, params = {} }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params).length
  )
    throw Error('Expected only parcel_id')
  const id = input.parcel_id
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: [where(id)],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('GIS query HTTP ' + response.status)
  record(response.json(), id)
  await tools.capture.save('parcel', response)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
