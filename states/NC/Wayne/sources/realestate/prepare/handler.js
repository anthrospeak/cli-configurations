const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{10}$/
const missing =
  /\b(?:PENDING|UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw Error('Invalid Wayne situs or conflicting unit')
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw Error('Ambiguous street')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Wayne',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const base = 'https://realestate.waynegov.com/ITSPublic/'
function check(ok, msg) {
  if (!ok) throw Error(msg)
}
function fields($) {
  const out = {}
  for (const el of $('.info-row-label').toArray()) {
    const label = clean($(el).text()).replace(/ *:$/, '')
    const value = $(el).next('.info-row-text')
    check(!Object.hasOwn(out, label) && value.length === 1, 'Conflicting field ' + label)
    out[label] = clean(value.text())
  }
  return out
}
function num(v) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v), 'Invalid number ' + v)
  return Number(v.replace(/,/g, ''))
}
function rows(data, n) {
  check(
    Array.isArray(data.rows) &&
      data.numRecords === data.rows.length &&
      data.total <= 1 &&
      data.rows.every((r) => r.cell?.length === n),
    'Unexpected or incomplete table',
  )
  return data.rows
}
function tableId(html, table) {
  const hits = [...html.matchAll(new RegExp('PopulateTable\\("' + table + '", \'\\{~id~:~(\\d+)~', 'g'))]
  check(hits.length === 1, 'Missing or repeated ' + table)
  return hits[0][1]
}
async function gather(id, post, load) {
  const search = await post('search', 'BasicSearch/GetSearchTablePartial/', {
    PageSize: 50,
    ParcelSearch: 'false',
    ParcelNumber: id,
  })
  check(search.includes('PopulateTable("BasicSearch"'), 'Invalid Wayne search form')
  const results = rows(
    JSON.parse(
      await post('result', 'BasicSearch/GetSearchTableData', {
        Page: 1,
        NumRows: 25,
        Table: 'BasicSearch',
        SortBy: 'AccountName1',
        SortOrder: 'Asc',
      }),
    ),
    8,
  )
  check(results.length === 1, 'Expected one Wayne parcel')
  const [owner, second, site, size, pin, alt, year, cardLink] = results[0].cell
  check(
    pin === id &&
      /^20\d\d$/.test(year) &&
      results[0].id === id + '/' + year &&
      load(cardLink)('a').attr('href') === base + 'AppraisalCard.aspx?id=' + id + '/' + year,
    'Conflicting parcel result',
  )
  const html = await post('parcel', 'BasicSearch/ViewParcel', { parcelNumber: id, taxYear: year })
  const $ = load(html),
    info = fields($)
  function section(label) {
    const legends = $('legend')
      .toArray()
      .filter((el) => clean($(el).text()) === label)
    check(legends.length === 1, 'Missing or repeated ' + label)
    return $(legends[0])
      .parent()
      .find('li')
      .toArray()
      .map((el) => clean($(el).text()))
      .filter(Boolean)
  }
  const [parcel, ...others] = section('PARCEL NUMBER')
  const locations = section('LOCATION INFORMATION')
  const city = locations.filter((x) => x.startsWith('CITY:')).map((x) => clean(x.slice(5)))
  const township = locations.filter((x) => x.startsWith('TOWNSHIP:')).map((x) => clean(x.slice(9)))
  const legal = section('LEGAL DESCRIPTION'),
    zoning = section('LOCAL ZONING')
  check(
    parcel === id &&
      !others.length &&
      info.ADDRESS === clean(site) &&
      city.length <= 1 &&
      township.length <= 1 &&
      legal.length <= 1 &&
      zoning.length <= 1,
    'Conflicting parcel summary',
  )
  const address = street(site, city[0] === '00' ? '' : city[0])
  const prid = tableId(html, 'SalesData')
  check(html.includes(base + 'AppraisalCard.aspx?prid=' + prid + "'"), 'Mismatched property card')
  const prop = {
    parcel_identifier: id,
    property_type: num(info.BUILDING) > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text: legal[0] || null,
  }
  if (zoning[0]) prop.zoning = zoning[0]
  const value = {
    tax_year: +year,
    property_land_amount: num(info.LAND),
    property_building_amount: num(info.BUILDING),
    property_market_value_amount: num(info.MARKET),
    property_assessed_value_amount: num(info.ASSESSED),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  check(
    value.property_land_amount + value.property_building_amount + num(info.OBXF) ===
      value.property_market_value_amount &&
      value.property_market_value_amount - num(info.DEFERRED) === value.property_assessed_value_amount,
    'Inconsistent assessment',
  )
  const result = {
    id,
    prid,
    year,
    address,
    prop,
    value,
    info,
    owners: [owner, second],
    township: township[0] || null,
  }
  // SALES
  const sales = rows(
    JSON.parse(
      await post('sales', 'Base/StaticTableData/', {
        Page: 1,
        NumRows: null,
        Table: 'SalesData',
        PostData: JSON.stringify({ id: prid }),
      }),
    ),
    9,
  )
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(info['DEED DATE'])
  const ref = /^([0-9A-Z]+) \/ (\d+)$/.exec(info['DEED BOOK/PAGE'])
  if (date && ref && !/^0+$/.test(ref[1]) && +ref[2]) {
    const day = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0')
    check(
      day > '1900-01-01' && +date[3] <= +year && new Date(day).toISOString().slice(0, 10) === day,
      'Invalid deed date',
    )
    const matches = sales.filter(({ cell: c }) => c[1] === ref[1] && c[2] === ref[2])
    check(
      matches.every(({ cell: c }) => +c[3] === +date[1] && c[4] === date[3]),
      'Conflicting transfer date',
    )
    result.transfer = { book: ref[1], page: ref[2], day, unique: matches.length === 1 }
  }
  result.sales = sales
  // END SALES
  return result
}
async function acquireParcel({ input, params, tools }) {
  check(
    Object.keys(params || {}).length === 0 &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      typeof input.parcel_id === 'string' &&
      parcelPattern.test(input.parcel_id),
    'Only Wayne parcel_id accepted',
  )
  const r = await gather(
    input.parcel_id,
    async (name, path, json) => {
      const response = await tools.http.request({ url: base + path, method: 'POST', json })
      check(response.status === 200, 'HTTP ' + response.status + ' for ' + name)
      await tools.capture.save(name, response)
      return response.text()
    },
    tools.cheerio.load,
  )
  const card = await tools.http.request({
    method: 'GET',
    url: base + 'AppraisalCard.aspx',
    multiValueQueryString: { prid: [r.prid] },
  })
  check(card.status === 200 && card.type === 'application/pdf', 'Appraisal card unavailable')
  await tools.capture.save('card', card)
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
