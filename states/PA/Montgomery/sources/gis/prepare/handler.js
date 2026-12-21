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
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  validate(id)
  check(
    Object.keys(input).join() === 'parcel_id' && !Object.keys(params || {}).length,
    'Only parcel_id is accepted',
  )
  async function get(q) {
    const resp = await tools.http.request({ url, method: 'GET', multiValueQueryString: q })
    check(resp.status === 200, 'Montgomery County HTTP ' + resp.status)
    check(
      !/sessionid|access_token|auth_token|api_key|password|set-cookie|__RequestVerificationToken|g-recaptcha|grecaptcha\.|hcaptcha|cf-turnstile|access denied/i.test(
        resp.text(),
      ),
      'Restricted or sensitive response',
    )
    return resp
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 1800))

  const response = await get(query(id))
  const { countQuery } = parcel(response.json(), id)
  await tools.capture.save('parcel', response)
  if (countQuery) {
    await pause()
    const checkDeed = await get(countQuery)
    count(checkDeed.json())
    await tools.capture.save('deedcount', checkDeed)
  }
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
