const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IL (60\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || typeof unit !== 'string' || !line)
    throw Error('Missing DuPage property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw Error('Invalid unit')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^(?:[1-9]\d*[A-Z]?|\d{1,2}[NSEW]\d{3})$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX)\b/.test(name)
  )
    throw Error('Ambiguous or placeholder situs')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IL',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'DuPage',
    country_code: 'US',
    route_number: null,
  }
}
const url = 'https://propertylookup.dupagecounty.gov/datalets/datalet.aspx'
function pin(id) {
  if (typeof id !== 'string' || !/^0[1-9]\d{8}$/.test(id))
    throw Error('Expected ten-digit DuPage PIN')
  return id
}
function cells($, name) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or ambiguous ' + name)
  return table
    .find('tr')
    .toArray()
    .map((row) =>
      $(row)
        .children('td')
        .toArray()
        .map((c) => {
          const t = $(c)
          t.find('br').replaceWith(' ')
          return clean(t.text())
        }),
    )
    .filter((row) => row.some(Boolean))
}
function value(rows, key) {
  const found = rows.filter((r) => r[0] === key)
  if (found.length !== 1 || found[0].length !== 2) throw Error('Missing or duplicate ' + key)
  return found[0][1]
}
function grid($, name, header) {
  const rows = cells($, name)
  if (
    rows.shift()?.join('|') !== header ||
    !rows.length ||
    rows.some((r) => r.length !== header.split('|').length)
  )
    throw Error('Invalid ' + name)
  return rows
}
const noData = ($) => clean($('.holder').text()) === '-- No Data --'
async function collect(id, read) {
  pin(id)
  const pages = {}
  let street, city, year
  async function load(key, mode, extra = {}) {
    const $ = await read(key, { mode, UseSearch: 'no', pin: id, ...extra })
    const check = (sel, expected) => $(sel).length === 1 && $(sel).attr('value') === expected
    const top = $('td.DataletHeaderTop')
      .toArray()
      .map((c) => clean($(c).text()))
    const line = clean($('td.DataletHeaderBottom[align=right]').text())
    const date = $('#hdTaxYear').attr('value')
    const num = id.replace(/^(..)(..)(...)(...)$/, '$1-$2-$3-$4')
    if (
      !check('#hdPin', id) ||
      !check('#hdXPin', id) ||
      !check('#hdMode', mode.toUpperCase()) ||
      !check('#hdJur', '022') ||
      !/^20\d\d$/.test(date) ||
      top[0] !== 'PARCEL NUMBER: ' + num ||
      top[1] !== 'COUNTY #: 022' ||
      !top.includes('Tax Year: ' + date + ' (Taxes Payable in ' + (+date + 1) + ').') ||
      !line ||
      $('td.DataletHeaderBottom[align=right]').length !== 1 ||
      !top.at(-1) ||
      (street && (line !== street || city !== top.at(-1) || date !== (extra.taxyr || year)))
    )
      throw Error('Conflicting DuPage header ' + key)
    if (!street) {
      street = line
      city = top.at(-1)
      year = date
    }
    pages[key] = $
    return $
  }
  const profile = await load('profile', 'profileall')
  const parcel = cells(profile, 'Parcel')
  if (
    value(parcel, 'Tax Year:') !== year ||
    value(parcel, 'Property Location:') !== street ||
    value(cells(profile, 'Parcel Status'), 'Active/Deactive:') !== 'Active' ||
    value(cells(profile, 'Tax District Information'), 'County:') !== 'COUNTY OF DU PAGE'
  )
    throw Error('Inactive or conflicting parcel')
  const site = address(street, value(parcel, 'Building/Unit #:'), value(parcel, 'City/State/Zip:'))
  if (site.city_name !== city) throw Error('Conflicting situs city')
  await load('owner', 'owner')
  const values = grid(
    await load('values', 'values_hist'),
    'Assessed Value History',
    'Asmt Year|Pay Year|Class|Land AV|Building AV|Total AV|Taxable EAV|Value Change Reason',
  )
  if (values[0][0] !== year || new Set(values.map((r) => r[0])).size !== values.length)
    throw Error('Conflicting assessment years')
  for (const [y, pay] of values) {
    if (!/^20\d\d$/.test(y) || +pay !== +y + 1) throw Error('Invalid assessment year')
    if (y !== year) {
      const historical = cells(await load('credits' + y, 'profileall', { taxyr: y }), 'Parcel')
      // Historic profile fields can omit the state and street prefix. The full
      // street header and city must still agree, and an explicit conflict fails.
      const oldStreet = value(historical, 'Property Location:')
      const withoutPrefix = site.street_pre_directional_text
        ? street.replace(' ' + site.street_pre_directional_text + ' ', ' ')
        : street
      const oldPlace = value(historical, 'City/State/Zip:')
      const place = value(parcel, 'City/State/Zip:')
      if (
        value(historical, 'Tax Year:') !== y ||
        ![street, withoutPrefix].includes(oldStreet) ||
        ![place, place.replace(' IL ', ' ')].includes(oldPlace) ||
        value(historical, 'Building/Unit #:') !== value(parcel, 'Building/Unit #:')
      )
        throw Error('Historical situs conflict ' + y)
    }
    await load('bill' + y, 'tax_all', { taxyr: y })
  }
  const sales = await load('sales', 'sales')
  const transfers = []
  const rows = noData(sales)
    ? []
    : grid(sales, 'Sales', 'Sale Date|Sale Price|Doc. Type|Document #|Grantor/Seller|Grantee/Buyer')
  if (rows.length) {
    let more = {},
      history
    for (let i = 1; ; i++) {
      const key = 'transfer' + i
      const $ = await load(key, 'conveyance', more)
      if (i === 1 && noData($)) break
      const list = grid($, 'Conveyance History', 'Tax Year:|Instrument #:')
      if (!history) history = list
      if (JSON.stringify(list) !== JSON.stringify(history) || i > list.length)
        throw Error('Conveyance list changed')
      const info = cells($, 'Transfer'),
        details = cells($, 'Conveyance Details')
      const doc = list[i - 1][1],
        primary = value(info, 'Primary Parcel:')
      if (
        !doc ||
        doc !== value(info, 'Instrument #:') ||
        doc !== value(details, 'Instrument #:') ||
        primary !== value(details, 'Primary Parcel:')
      )
        throw Error('Conflicting conveyance detail')
      transfers.push({
        key,
        doc,
        primary,
        count: value(info, 'Total Parcels:'),
        date: value(info, 'Instr Date:'),
      })
      if (i === list.length) break
      // The portal publishes a card number and a numeric grid position for each detail.
      const next = $('a.NavArrows[title="next page"]').first().attr('href') || ''
      const match =
        /^\.\.\/Datalets\/Datalet\.aspx\?mode=conveyance&UseSearch=no&pin=(\d+)&jur=022&taxyr=(\d+)&card=(\d+)&item=1&State=([\d|]+)&items=6$/i.exec(
          next,
        )
      if (!match || match[1] !== id || match[2] !== year || Number(match[3]) !== i + 1)
        throw Error('Broken conveyance pagination')
      more = { jur: '022', taxyr: year, card: match[3], item: '1', State: match[4], items: '6' }
    }
  }
  return { site, profile, parcel, pages, year, values, rows, transfers }
}
async function acquireParcel({ input, tools, params }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  await collect(input.parcel_id, async (key, query) => {
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: Object.fromEntries(Object.entries(query).map(([k, v]) => [k, [v]])),
    })
    if (response.status !== 200) throw Error('Property lookup HTTP ' + response.status)
    const $ = tools.cheerio.load(response.text())
    await tools.capture.save(key, response)
    return $
  })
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
