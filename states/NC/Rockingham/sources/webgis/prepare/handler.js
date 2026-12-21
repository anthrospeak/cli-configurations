const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^[1-9]\d{5}$/.test(id)
function situs(raw, unit = '', city = '', zip = '') {
  const line = clean(raw)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|RD|LN|CT|DR|TRL|CIR|BLVD|AVE|PKWY|WAY|PL|HWY|TER|LOOP|PATH|RUN|EXT|CV|PT|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const bad =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NO NAME|NO STREET|NO SITUS|NONE|NA|N A|UNK|NULL|UNAVAILABLE|VACANT|UNDEFINED|TBD|TBA|PENDING|VARIOUS|NOT AVAILABLE|NOT ASSIGNED|NOT PROVIDED|ADDRESS|MULTIPLE|UNDETERMINED|PLACEHOLDER|PO BOX|P O BOX|AND|OR)\b/
  const separate = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |#)\s*/, '')
  const key = separate || m?.[6]
  if (
    !m ||
    bad.test(line) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:\d+|UNIT|APT|STE|LOT|SUITE|BLDG)\b/.test(m[3]) ||
    (m[6] && separate && m[6] !== separate) ||
    (clean(unit) && !separate) ||
    (key && (!/^[A-Z0-9][A-Z0-9-]*$/.test(key) || bad.test(key) || /^0+$/.test(key))) ||
    (clean(city) && (!/^[A-Z][A-Z '-]+$/.test(clean(city)) || bad.test(clean(city)))) ||
    (clean(zip) && !/^2[78]\d{3}(?:-?\d{4})?$/.test(clean(zip)))
  )
    throw Error('Ambiguous or missing Rockingham situs')
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: key || null,
    route_number: null,
    city_name: clean(city) || null,
    county_name: 'Rockingham',
    state_code: 'NC',
    country_code: 'US',
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
const base = 'https://www.webgis.net/nc/Rockingham/'
const url = base + 'PropertyCard.php'
function readCard(html, id, load) {
  const $ = load(html)
  const pages = $('pre')
    .toArray()
    .map((e, index) => {
      const page = $(e).text().replace(/\r/g, '')
      const ids = [...page.matchAll(/PARCEL ID\.\.\s*(\S+)/g)]
      if (
        ids.length !== 1 ||
        ids[0][1] !== id ||
        !page.includes('ROCKINGHAM COUNTY') ||
        !page.includes('PROPERTY CARD') ||
        Number(page.match(/PAGE +(\d+)/)?.[1]) !== index + 1
      )
        throw Error('Wrong or missing Rockingham parcel page')
      return page
    })
  if (!valid(id) || !pages.length || $('title').text().trim() !== 'Rockingham County NC Property Card')
    throw Error('Wrong Rockingham card')
  const pins = pages.map((page) => page.match(/PIN\.\.\. +(\d{4} \d{2} \d{2} \d{4} \d\d)/)?.[1])
  if (!pins[0] || new Set(pins).size !== 1) throw Error('Missing or conflicting card PIN')
  const text = pages.join('\n')
  const year = Number(text.match(/FOR YEAR (\d{4})/)?.[1])
  if (
    !(year >= 1900 && year < 2100) ||
    pages.some((page) => !page.includes('FOR YEAR ' + year)) ||
    !/^PARCEL STATUS\.\.\. ACTIVE\s/m.test(text) ||
    !text.includes('TOTAL PARCEL VALUES----')
  )
    throw Error('Inactive, incomplete or conflicting card')
  const lines = text.split('\n')
  const loc = lines.filter((l) => l.slice(32, 43) === 'LOCATION...')
  if (loc.length !== 1) throw Error('Expected one site location')
  // The situs is printed to the right of owner line 2. The mailing block below is separate.
  const line = clean(loc[0].slice(43, 86))
  const city = clean(loc[0].slice(86))
  if (/\b(?:ETJ|COUNTY|DISTRICT|TWP|RURAL)\b/.test(city)) throw Error('Unclear location suffix')
  const address = situs(line, '', city)
  for (const l of lines.filter((l) => l.startsWith(' LOCATION #.....'))) {
    const other = clean(l.slice(25, 77))
    // An accessory building can repeat only the street without the house number.
    if (other && other !== line && other !== line.replace(/^\S+ /, ''))
      throw Error('Conflicting improvement site')
  }
  const idx = lines.findIndex((l) => l.slice(32, 43) === 'LEGAL DESC:')
  if (idx < 0) throw Error('Missing legal block')
  const legal = clean(lines[idx].slice(43, 68).padEnd(25, ' ') + lines[idx + 1].slice(44, 75)) || null
  const main = new Set([...text.matchAll(/IMPROVEMENT # +(\d+) +MAJOR IMPR/g)].map((m) => m[1]))
  if (main.size > 1) throw Error('Multiple major improvements')
  const building = main.size
    ? text
        .split(/IMPROVEMENT # +\d+ +MAJOR IMPR[^\n]*/)
        .slice(1)
        .map((s) => s.split(/IMPROVEMENT #/)[0])
        .join('\n')
    : ''
  const property = {
    parcel_identifier: id,
    property_type: building ? 'Building' : 'LandParcel',
    property_legal_description_text: legal,
  }
  if (/\bLIFE ESTATE\b/.test(legal)) property.ownership_estate_type = 'LifeEstate'
  if (/DESCRIPTION +RESIDENTIAL\b/m.test(text)) property.property_usage_type = 'Residential'
  if (/IMPROVEMENT # +\d+/.test(text)) property.build_status = 'Improved'
  const years = building.match(/ACT\/EFF YR\/AGE\.\. +(\d{4}) +(\d{4})/)
  if (years) {
    if (
      Number(years[1]) < 1600 ||
      Number(years[2]) < 1600 ||
      Number(years[1]) > year ||
      Number(years[2]) > year
    )
      throw Error('Conflicting building year')
    property.property_structure_built_year = Number(years[1])
    property.property_effective_built_year = Number(years[2])
  }
  if (/SINGLE FAMILY DWELL/.test(building)) property.number_of_units = 1
  const zones = new Set([...text.matchAll(/^ +\d+ +([A-Z][A-Z0-9-]*) +\d+ +(?:AC|FF) /gm)].map((m) => m[1]))
  if (zones.size === 1) property.zoning = [...zones][0]
  const location = {
    block: legal?.match(/\bBLK +([A-Z0-9]+)/)?.[1] || null,
    lot: legal?.match(/\b(?:LOT +)(\d+)(?= |PB|$)/)?.[1] || null,
    range: null,
    section: null,
    township: clean(text.match(/TOWNSHIP\.\.\. +([^\n]+)/)?.[1]) || null,
  }
  return {
    text,
    lines,
    building,
    year,
    address,
    property,
    location,
    names: [lines.find((l) => l.includes('PARCEL ID..')).slice(0, 32), loc[0].slice(0, 32)],
  }
}
function valuations({ text, year, building }) {
  const total = text.match(
    /TOTAL PARCEL VALUES----[^\n]* (\d{4}) VALUE *\n +FMV\.+ +([\d,]+) +([\d,]+) +([\d,]+) +([\d,]+) *\n +APV\.+ +([\d,]+) +([\d,]+) +([\d,]+) +([\d,]+)/,
  )
  if (!total) throw Error('Missing parcel totals')
  const [prior, land, improvements, fmv, oldFmv, apvLand, apvBuilding, apv, oldApv] = total
    .slice(1)
    .map((v) => Number(v.replace(/,/g, '')))
  if (prior !== year - 1 || land + improvements !== fmv || apvLand + apvBuilding !== apv)
    throw Error('Conflicting parcel totals')
  const tax = (
    tax_year,
    property_market_value_amount,
    property_assessed_value_amount,
    property_building_amount = null,
  ) => ({
    tax_year,
    property_market_value_amount,
    property_assessed_value_amount,
    property_building_amount,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  const current = tax(year, fmv, apv, apvBuilding)
  current.property_land_amount = apvLand
  const cost = building.match(/RCN\.\.\. +PCT COMPLETE +100 +x +([\d,]+)/)
  if (cost) current.building_replacement_cost_amount = Number(cost[1].replace(/,/g, ''))
  return oldFmv || oldApv ? [current, tax(prior, oldFmv, oldApv)] : [current]
}
function transfers({ text }) {
  if (text.split('DEED BK/PAGE').length !== 2 || !text.includes('LAND SEGMENTS'))
    throw Error('Incomplete history')
  const body = text
    .split(
      /DEED BK\/PAGE +SALE DATE +SALES INSTRUMENT +DISQUALIFIED +SALE AMOUNT +STAMP AMOUNT +DEED NAME/,
    )[1]
    ?.split(/-+ +LAND SEGMENTS/)[0]
  if (!body) throw Error('Missing sales history')
  const result = []
  for (const row of body.split('\n')) {
    if (!row.trim() || row.startsWith('DEATH STATE:')) continue
    const date = row
      .slice(14, 24)
      .trim()
      .match(/^(\d{1,2})\/(\d\d)\/(\d{4})$/)
    if (!date) throw Error('Unrecognized sales row')
    const type = clean(row.slice(26, 42))
    const reason = clean(row.slice(43, 58))
    if (
      ['SPLIT', '*INVALID', 'PARENT PARCEL', 'PLATBOOK', 'SPLIT/NO SALE'].includes(type) ||
      reason === 'SPLIT/NO SALE'
    )
      continue
    if (
      !/^(?:SALE|DEED|WILL|ESTATE|QUIT CLAIM DEE|TRUSTEES DEED|CORRECTED DEED|WARRANTY DEED|GIFT DEED)$/.test(
        type,
      )
    )
      throw Error('Unclassified transfer ' + type)
    const day = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2]
    if (
      day <= '1900-01-01' ||
      day >= '2100-01-01' ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      throw Error('Invalid transfer date')
    const [book, page] = row.slice(0, 14).trim().split(/ +/)
    const sale = { ownership_transfer_date: day }
    // Stamp amount is a separate column. Do not allocate a multi-parcel price or partial-interest amount.
    const price = row.slice(58, 70).trim()
    if (price && !/^\d{1,3}(?:,\d{3})*$/.test(price)) throw Error('Invalid sale amount')
    if (
      ['QUALIFIED', 'RELATED BUS OR', 'OTHER'].includes(reason) &&
      !/(?:MULTI|ADDITIONAL|OTHER) PARCEL|MULTIPLE LOTS/.test(row) &&
      Number(price.replace(/,/g, '')) > 0
    )
      sale.purchase_price_amount = Number(price.replace(/,/g, ''))
    const deed =
      reason !== 'CONVERTED' && book && page && !/^0+$/.test(book) && !/^0+$/.test(page)
        ? { book, page }
        : null
    result.push({
      sale,
      deed,
      deedName: type === 'DEED' ? clean(row.slice(88)) : null,
    })
  }
  return result.sort((a, b) => b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date))
}
async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    !valid(input.parcel_id)
  )
    throw Error('Expected only six-digit parcel_id')
  const id = input.parcel_id
  const card = await tools.http.request({ method: 'GET', url, multiValueQueryString: { pid: [id] } })
  if (card.status !== 200) throw Error('Rockingham card HTTP ' + card.status)
  const data = readCard(card.text(), id, tools.cheerio.load)
  valuations(data)
  transfers(data)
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
