const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|ALL|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Tpke Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    TURNPIKE: 'Tpke',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw Error('Missing, conflicting or unsupported address')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw Error('Conflicting site units')
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw Error('Ambiguous site unit')

  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const cardinal = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' }
  if (words.length > 2 && Object.hasOwn(cardinal, words[0])) words[0] = cardinal[words[0]]
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Coffee',
  }
}

// Coffee County archive. Query the public Map search, including paid receipts.
const root = 'https://tennesseetrustee.org/'
const pin = /^((?!000)\d{3}[A-Z]?)([A-Z]?)((?!00000)\d{5})(000)$/
function form(id) {
  const [, map, group, parcel] = pin.exec(id)
  return (
    'search%5B6%5D=' +
    map +
    '&search%5B8%5D=' +
    group +
    '&search%5B9%5D=' +
    parcel.slice(0, 3) +
    '.' +
    parcel.slice(3) +
    '&search%5B11%5D='
  )
}
function table($, id) {
  const [, map, group, parcel] = pin.exec(id)
  if (!/COFFEE COUNTY/.test(clean($('body').text())) || !$('a[href*="entity=coffee"]').length)
    throw Error('Wrong trustee')
  const table = $('[data-open-card]').first().closest('table')
  const labels = table
    .find('thead th')
    .toArray()
    .map((el) => clean($(el).text()))
  if (
    labels.slice(1, 8).join('|') !==
    'PROPERTY ADDRESS|RECEIPT NUMBER|RECEIPT YEAR|CONTROL MAP|GROUP|PARCEL|SL'
  )
    throw Error('Missing tax search results')
  // The archive was last updated in June 2024. Reject later roll years.
  const rows = []
  for (const tr of table.find('tbody tr').toArray()) {
    const cells = $(tr)
      .children('td')
      .toArray()
      .map((x) => clean($(x).text()))
    const [, street, receipt, year, sheet, g, p, si] = cells
    if (
      cells.length < 8 ||
      !/^\d{1,3}\.\d\d$/.test(p) ||
      sheet !== map ||
      g !== group ||
      p.replace('.', '').padStart(5, '0') !== parcel ||
      (si && si !== '000')
    )
      throw Error('Conflicting map, parcel or special interest')
    const cards = $(tr).find('[data-open-card]'),
      key = cards.attr('data-open-card')
    if (
      cards.length !== 1 ||
      !/^\d+$/.test(key) ||
      !/^\d+$/.test(receipt) ||
      !/^(?:19\d{2}|20[01]\d|202[0-4])$/.test(year) ||
      rows.some((x) => x.key === key || x.year === year)
    )
      throw Error('Ambiguous trustee receipt')
    rows.push({ year, receipt, key, street })
  }
  if (!rows.length || rows.length !== $('[data-open-card]').length)
    throw Error('Missing trustee receipt')
  rows.sort((a, b) => b.year - a.year)
  // The newest receipt and its card must independently identify a numbered
  // situs. A historical receipt can print only that same street. Such a
  // receipt contributes a levy by year and number, never a house number.
  const site = taxSite(rows[0].street)
  rows[0].site = site
  const streetOnly = [site.street_pre_directional_text, site.street_name,
    site.street_suffix_type, site.street_post_directional_text].filter(Boolean).join(' ').toUpperCase()
  for (const older of rows.slice(1)) {
    if (!site.unit_identifier && !/\d/.test(older.street)) {
      const parts = older.street.split(' ')
      const type = suffix(parts.at(-1))
      if (type) parts[parts.length - 1] = type.toUpperCase()
      if (parts.join(' ') === streetOnly) continue
    }
    if (JSON.stringify(taxSite(older.street)) !== JSON.stringify(site))
      throw Error('Conflicting property addresses')
  }
  return rows
}
function taxSite(street) {
  // Early search rows print the house number last. The tax cards repeat the situs.
  const line = clean(street)
  const reversed = /^([A-Z].*) (\d+[A-Z]?)$/.exec(line)
  return siteOf({
    street: reversed ? reversed[2] + ' ' + reversed[1] : line,
    city: null,
    zip: null,
    state: 'TN',
  })
}
function field($, name) {
  const cell = $('td').filter((_, e) => clean($(e).text()) === name + ':')
  if (cell.length !== 1 || !cell.next('td').length) throw Error('MISSING_OR_REPEATED_CARD_FIELD')
  return clean(cell.next('td').text())
}
function validateCard($, id, row) {
  if (
    !clean($.root().text()).includes('COFFEE COUNTY') ||
    field($, 'COUNTY #') !== '16' ||
    field($, 'PROPERTY ID').replaceAll(' ', '') !== id ||
    field($, 'RECEIPT YEAR') !== row.year ||
    field($, 'RECEIPT NUMBER') !== row.receipt
  )
    throw Error('CONFLICTING_TRUSTEE_CARD')
  if (JSON.stringify(taxSite(field($, 'PROPERTY ADDRESS'))) !== JSON.stringify(row.site))
    throw Error('CONFLICTING_CARD_ADDRESS')
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !pin.test(id) ||
    Array.isArray(input) ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(input).length !== 1 ||
    Object.keys(params || {}).length
  )
    throw Error('Only a Coffee parcel_id string is accepted')
  const pause = () => new Promise((resolve) => setTimeout(resolve, 2000))
  async function request(spec) {
    let res
    try {
      res = await tools.http.request(spec)
    } catch {
      throw Error('TRUSTEE_REQUEST_FAILED')
    }
    if (res.status !== 200) throw Error('TRUSTEE_REQUEST_FAILED')
    if (/captcha|password|access.token|sessionid|api.key|verificationtoken/i.test(res.text()))
      throw Error('Unexpected protected trustee response')
    return res
  }
  const home = await request({
    url: root,
    multiValueQueryString: { entity: ['coffee'], state: ['TN'] },
  })
  if (!home.text().includes('Coffee County') || !home.text().includes('action="search.php"'))
    throw Error('Missing Coffee County map search')
  await pause()
  const result = await request({
    url: root + 'search.php',
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form(id),
  })
  const rows = table(tools.cheerio.load(result.text()), id)
  // One card contains the year-by-year levy history. Fetch only the newest
  // assessment to avoid duplicating owner and payment details across years.
  const row = rows[0]
  await pause()
  const card = await request({
    url: root + 'taxcard.php',
    multiValueQueryString: { id: [row.key] },
  })
  validateCard(tools.cheerio.load(card.text()), id, row)
  await tools.capture.save('search', result)
  await tools.capture.save('assessment', card)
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
