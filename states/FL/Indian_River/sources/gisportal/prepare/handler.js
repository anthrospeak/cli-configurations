const layer =
  'https://gisportal.ircgov.com/server3/rest/services/IRCPA/Parcels_MS/MapServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{14}\.\d$/.test(id))
    throw Error('Expected Indian River parcel number')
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
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete public roll entry')
  const r = data.features[0].attributes
  if (r.PP_PIN !== id || !Number.isSafeInteger(r.NEW_PROP_ID) || r.NEW_PROP_ID < 1 ||
      [r.LINK_TO_PA,r.LINK_TO_PA2].some(v => v && !v.endsWith('&KeyValue=' + id))) throw Error('Conflicting parcel keys')
  const street = upper([r.AD_FROM,r.AD_PREDIR,r.AD_STNAME].filter(Boolean).join(' '))
  const line = upper(r.SITE_ADDR)
  const unit = upper(r.AD_UNIT).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/,'')
  if (!street || !line || !r.AD_FROM || !r.AD_STNAME ||
      (line !== street && (!unit || ![' ', ' #', ' # ', ' UNIT ', ' APT ', ' STE '].some(s => line === street+s+unit))))
    throw Error('Conflicting parcel situs')
  const zip = /^(329\d\d)(?:-(\d{4}))?$/.exec(clean(r.AD_ZIP))
  if (!zip) throw Error('Missing or invalid Indian River ZIP')
  const site = address(street, unit ? 'UNIT '+unit : '', r.AD_CITY,zip[1])
  if (/^04/.test(r.PROPUSE_CD) && !unit) throw Error('Condominium without unit evidence')
  if (!Number.isInteger(r.SALE_YEAR) || r.SALE_YEAR<1800 || !Number.isInteger(r.SALE_MONTH) ||
      r.SALE_MONTH<1 || r.SALE_MONTH>12 || !Number.isFinite(r.SALE_PRICE) || r.SALE_PRICE<=0 ||
      !Number.isSafeInteger(r.UPD_DATE) || Date.UTC(r.SALE_YEAR,r.SALE_MONTH-1,1)>r.UPD_DATE)
    throw Error('No supported sale amount and month')
  return {r, site:{...site, county_name:'Indian River',plus_four_postal_code:zip[2]||null}}
}
async function acquireParcel({ input, tools, params = {} }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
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
  if (response.status !== 200) throw Error('Roll query HTTP ' + response.status)
  record(response.json(), id)
  await tools.capture.save('roll', response)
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
