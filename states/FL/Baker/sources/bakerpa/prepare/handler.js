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
      .replace(
        / (STREET|ROAD|LANE|CIRCLE|DRIVE|AVENUE|COURT|TRAIL|BOULEVARD)(?= |$)/g,
        (_, word) =>
          ' ' +
          {
            STREET: 'ST',
            ROAD: 'RD',
            LANE: 'LN',
            CIRCLE: 'CIR',
            DRIVE: 'DR',
            AVENUE: 'AVE',
            COURT: 'CT',
            TRAIL: 'TRL',
            BOULEVARD: 'BLVD',
          }[word],
      )
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|ADDRESS|NONAME|MISSING|TEST|UNDEFINED|NOT APPLICABLE|NO NUMBER|UNIDENTIFIED|TBA|NO CITY|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|X+)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL|CIR|TRL) \d/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    (postal !== null && !/^3[2-4]\d{3}$/.test(clean(postal))) ||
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
    postal_code: clean(postal) || null,
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}
const pageURL = 'https://www.bakerpa.com/propertydetails.php'
const apiURL = 'https://www.bakerpa.com/data5.php'
function validId(id) {
  if (typeof id !== 'string' || !/^\d{3}[NS]\d{14}$/.test(id))
    throw Error('Expected a compact Baker parcel ID')
  return id
}
function field($, key) {
  const node = $('[id="' + key + '"]')
  if (node.length !== 1) throw Error('Missing or duplicate ' + key)
  return clean(node.text())
}
function pageId($) {
  if (
    clean($('title').text()) !== 'Parcel Details' ||
    !/Baker County Property Appraiser/i.test($('body').text())
  )
    throw Error('Not a Baker property record')
  return validId(field($, 'main_parcel'))
}
function amount(value) {
  if (
    !/^\d+(?:\.\d{1,2})?$/.test(String(value)) ||
    !Number.isSafeInteger(Math.round(Number(value) * 100))
  )
    throw Error('Invalid amount')
  return Number(value)
}
function record($, r, id) {
  if (
    pageId($) !== id ||
    r.success !== true ||
    r.PIN !== id ||
    clean(r.dsp_strap).replaceAll('-', '') !== id
  )
    throw Error('Conflicting Baker parcel references')
  if (
    typeof r.str_num !== 'string' ||
    typeof r.city1 !== 'string' ||
    upper(field($, 'site_address')) !== upper(r.str_num + ' ' + r.city1 + ', FL')
  )
    throw Error('Conflicting Baker situs')
  const site = { ...address(r.str_num, '', r.city1, null), county_name: 'Baker' }
  const legal = clean(r.legal.join(' '))
  if (
    !legal ||
    legal !== field($, 'legal') ||
    field($, 'use_cd') !== clean(r.use_cd + ' - ' + r.dscr) ||
    field($, 'acres') !== clean(r.acres)
  )
    throw Error('Property descriptions differ')
  const unit = /^(?:LEG )?(?:UNIT|APT) #?([A-Z0-9-]+)\b/.exec(legal)
  if ((unit && unit[1] !== site.unit_identifier) || (/^04/.test(r.use_cd) && !site.unit_identifier))
    throw Error('Missing or inconsistent unit')
  const years = [
    ...$('body')
      .text()
      .matchAll(/All values displayed are (20\d\d) Certified values\./gi),
  ]
  if (years.length !== 1) throw Error('Missing or ambiguous certified year')
  const year = Number(years[0][1])
  for (const key of [
    'land_cm',
    'land_ca',
    'xf',
    'bld',
    'mkt',
    'cap_co',
    'cap_sch',
    'ex_val_co',
    'ex_val_sch',
    'tax_val_co',
    'tax_val_sch',
    'diff',
  ]) {
    const val = key === 'diff' ? amount(r.diff_hx) + amount(r.diff_cap) : amount(r[key])
    if (amount(field($, key).replace(/^\$/, '').replaceAll(',', '')) !== val)
      throw Error('Contradictory valuation ' + key)
  }
  for (const k of ['co', 'sch'])
    if (amount(r['cap_' + k]) - amount(r['ex_val_' + k]) !== amount(r['tax_val_' + k]))
      throw Error('Inconsistent taxable value')
  function checkRows(rows, keys) {
    if (!Array.isArray(rows)) throw Error('Missing parcel table')
    for (const [key, parallel] of Object.entries(keys)) {
      if (
        !Array.isArray(r[parallel]) ||
        rows.length !== r[parallel].length ||
        rows.some((row, i) => row[key] !== r[parallel][i])
      )
        throw Error('Conflicting ' + parallel)
    }
  }
  checkRows(r.buildings, {
    number: 'bld_num',
    code: 'bld_cd',
    year_built: 'yr_act',
    year_effective: 'yr_eff',
    heated_area: 'heated',
    effective_area: 'adj_area',
    value: 'bld_val',
  })
  checkRows(r.exemptions, { code: 'ex_cd', description: 'ex_dsc', value: 'ex_val' })
  checkRows(r.sales, {
    date: 'sale_dos',
    instrument_type: 'sale_instr',
    qualification_code: 'sale_qu',
    vacant_improved: 'sale_vi_flag',
    book: 'sale_bk',
    page: 'sale_pg',
    price: 'sale_amt',
    combined_instrument: 'sale_comb',
  })
  const table = $('#sales_container tr').filter((_, el) => $(el).find('td').length > 0)
  if (table.length !== r.sales.length) throw Error('Sale count differs')
  const seen = new Set(),
    instruments = []
  for (const [i, s] of r.sales.entries()) {
    const row = table.eq(i),
      cells = row
        .find('td')
        .toArray()
        .map((el) => clean($(el).text()))
    if (
      cells.length !== 8 ||
      cells.slice(0, 7).join('|') !==
        [
          i + 1,
          s.date,
          s.instrument_type,
          s.qualification_code,
          s.vacant_improved,
          s.book,
          s.page,
        ].join('|') ||
      amount(cells[7].replace(/^\$/, '').replaceAll(',', '')) !== amount(s.price)
    )
      throw Error('Conflicting sale row')
    if (
      !/^(?:18|19|20)\d\d-\d\d-\d\d$/.test(s.date) ||
      /^(?:1899-12-30|1900-01-01|1970-01-01)$/.test(s.date) ||
      !Number.isFinite(Date.parse(s.date)) ||
      new Date(s.date).toISOString().slice(0, 10) !== s.date
    )
      throw Error('Invalid sale date')
    const ref = clean(s.combined_instrument),
      key = s.book + '/' + s.page
    const target = /inst_num=([A-Z0-9]+)\\u0026/.exec(row.attr('onclick') || '')?.[1] || ''
    // The hyperlink sometimes pads a five-digit page differently from the detail field.
    // Keep the book and page only when both independently identify that same recording.
    if (target !== ref) {
      if (
        !/^\d{4}$/.test(s.book) ||
        !/^\d+$/.test(s.page) ||
        ![target, ref].every(
          (n) => /^\d+$/.test(n) && n.startsWith(s.book) && Number(n.slice(4)) === Number(s.page),
        )
      )
        throw Error('Recording reference mismatch')
    }
    instruments.push(target === ref && /^\d+$/.test(ref) ? ref : undefined)
    if (/^\d+$/.test(s.book) && /^\d+$/.test(s.page)) {
      if (seen.has(key) || (ref && ref !== s.book + s.page.padStart(8, '0')))
        throw Error('Duplicate or conflicting recording')
      seen.add(key)
    }
  }
  return { site, year, legal, instruments }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is accepted')
  const id = validId(input.parcel_id)
  const page = await tools.http.request({
    method: 'GET',
    url: pageURL,
    multiValueQueryString: { parcel: [id] },
  })
  if (
    page.status !== 200 ||
    /__VIEWSTATE|access_token|csrf|sessionid|password|api_key|auth_token/i.test(page.text())
  )
    throw Error('Unavailable public parcel page ' + page.status)
  const $ = tools.cheerio.load(page.text())
  if (pageId($) !== id) throw Error('Wrong parcel')
  // The same parcel's detail endpoint separates the street from the city and itemizes exemptions.
  const detail = await tools.http.request({ method: 'POST', url: apiURL, json: { parcel: id } })
  if (detail.status !== 200) throw Error('Unavailable Baker parcel data ' + detail.status)
  record($, detail.json(), id)
  await tools.capture.save('page', page)
  await tools.capture.save('detail', detail)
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
