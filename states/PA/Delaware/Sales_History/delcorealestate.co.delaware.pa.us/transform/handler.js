import { load } from 'cheerio'
// Delaware County Board of Assessment, PA, iasWorld Public Access.
// Own use only. The county prohibits sale of its data.
const url = 'http://delcorealestate.co.delaware.pa.us/pt/Datalets/Datalet.aspx'
const query = (pin, mode) => ({ mode: [mode], UseSearch: ['no'], pin: [pin] })
const valid = (pin) => typeof pin === 'string' && /^\d{11}$/.test(pin) && !/^(?:0+|9+)$/.test(pin)
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|NO NAME|NO STREET|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|NA|ADDRESS|UNAVAILABLE|UNDEFINED|WITHHELD|REDACTED|BOX|LOT|BLDG|AND)\b/
function site(line, municipality, legal) {
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (!match || invalid.test(line) || invalid.test(municipality) || /^0+$/.test(match[3]))
    throw Error('Missing or invalid situs')
  const unit = match[3] || null
  const legalUnits = [...legal.toUpperCase().matchAll(/\b(?:UNIT|APT|STE|SUITE)\s*#?\s*([A-Z0-9-]+)\b/g)]
  if (
    legalUnits.some((m) => m[1] !== unit) ||
    (!unit && /\b(?:CONDO|CONDOMINIUM|UNIT|APT|SUITE)\b/i.test(legal))
  )
    throw Error('Missing or conflicting unit')
  const words = match[2].split(' ')
  const direction = /^(N|S|W|E|NE|NW|SE|SW)$/
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      ROAD: 'Rd',
      STREET: 'St',
      TERR: 'Ter',
      TE: 'Ter',
      LA: 'Ln',
      LANE: 'Ln',
      DRIVE: 'Dr',
      COURT: 'Ct',
      CIRCLE: 'Cir',
    }[last] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg'
      .split(' ')
      .find((x) => x.toUpperCase() === last)
  const pre = direction.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some((w) => direction.test(w) || !/[A-Z]/.test(w) || /^(APT|UNIT|STE|SUITE|N-A)$/.test(w))
  )
    throw Error('Ambiguous street or unit')
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    route_number: null,
    municipality_name: municipality,
    county_name: 'Delaware',
    state_code: 'PA',
    country_code: 'US',
    // Locality and ZIP on the owner panels are mailing fields.
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function rows($, id) {
  const t = $('table[id="' + id + '"]')
  if (t.length !== 1) throw Error('Missing or duplicated table ' + id)
  return t
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((cell) => clean($(cell).text())),
    )
    .filter((row) => row.some(Boolean))
}
function fields($, id) {
  const out = Object.create(null)
  let last
  for (const row of rows($, id)) {
    const [key, value] = row
    if (row.length !== 2 || Object.hasOwn(out, key)) throw Error('Invalid or repeated field in ' + id)
    if (!key) {
      if (last !== 'Legal Description:') throw Error('Unexpected continuation in ' + id)
      out[last] = clean(out[last] + ' ' + value)
    } else {
      out[key] = value
      last = key
    }
  }
  return out
}
function identify($, pin, mode, previous) {
  function read(selector, attr) {
    const el = $(selector)
    if (el.length !== 1) throw Error('Missing or duplicate ' + selector)
    return attr ? el.attr(attr) : clean(el.text())
  }
  const hidden = (k) => read('#hd' + k, 'value')
  const year = hidden('TaxYear'),
    line = read('h1 td.DataletHeaderBottom[align=right]').toUpperCase()
  if (
    !valid(pin) ||
    hidden('Pin') !== pin ||
    hidden('XPin') !== pin ||
    hidden('Mode') !== mode.toUpperCase() ||
    hidden('Jur') !== '023' ||
    hidden('Card') !== '1' ||
    !/^20\d\d$/.test(year) ||
    +year > new Date().getUTCFullYear() + 1 ||
    read('h1 td.DataletHeaderTop[align=left]') !== 'PARID: ' + pin ||
    read('h1 td.DataletHeaderTop[align=right]') !== 'PROPERTY LOCATION:' ||
    $('a.NavArrows[title="next page"]').length
  )
    throw Error('Wrong or incomplete Delaware County parcel page')
  if (previous) {
    if (line !== previous.line || year !== previous.year) throw Error('Conflicting parcel headers')
    return previous
  }
  const parcel = fields($, 'Parcel'),
    legal = parcel['Legal Description:'] || ''
  const district = /^(\d{2}) ([A-Z][A-Z .'-]+)$/.exec(parcel['Municipality:'])
  if (
    !district ||
    district[1] !== pin.slice(0, 2) ||
    !parcel['Map Number:']?.startsWith(district[1] + '-') ||
    !parcel['Property Type:'] ||
    line !== parcel['Site Location:']?.toUpperCase()
  )
    throw Error('Conflicting municipality or site')
  return { year, line, parcel, legal, address: site(line, district[2], legal) }
}

const modes = ['profileall_pub']
// The Owner History grid has one sale price per transfer. No allocation is
// available for a combined conveyance. Preserve nominal transfers and dates.
function transfers($, record) {
  const [head, ...history] = rows($, 'Owner History')
  if (head?.join('|') !== 'Owner|Book|Page|Sale Date|Sale Price')
    throw Error('Unexpected transfer columns')
  const sales = [],
    seen = new Set()
  const combined =
    /\b(?:MULTI(?:PLE)?[- ]?(?:LOT|PARCEL|FOLIO)S?|(?:TWO|THREE|[2-9]|[1-9]\d+) (?:TAX )?(?:PARCEL|FOLIO|LOT)S?|ET AL PARCELS?|BULK|PACKAGE|COMBINED|VARIOUS|PARCELS|FOLIOS|LOTS|UNALLOCATED|AGGREGATE|BUNDLE|GROUP SALE|TOTAL CONSIDERATION|OTHER PARCEL|ADDITIONAL PARCEL|INCLUDES PARCEL|SOLD WITH|TOGETHER WITH)\b/i
  for (const row of history) {
    const [owner, book, page, date, price] = row
    if (row.length !== 5) throw Error('Incomplete owner history')
    if (date === '01-01-1900' && [book, page, price].every((x) => /^0*$/.test(x))) continue
    if (!/^\d\d-\d\d-\d{4}$/.test(date) || !/^\d*$/.test(price) || !Number.isSafeInteger(+price))
      throw Error('Malformed transfer')
    const [m, d, y] = date.split('-'),
      day = y + '-' + m + '-' + d
    if (
      +y < 1800 ||
      ['1899-12-30', '1900-01-01', '1970-01-01'].includes(day) ||
      Date.parse(day) > Date.now() ||
      new Date(day).toISOString().slice(0, 10) !== day ||
      (sales.length && sales.at(-1).facts.ownership_transfer_date < day)
    )
      throw Error('Invalid sale date or order')
    const deed = {}
    for (const [field, value] of Object.entries({ book, page })) {
      if (!/^[A-Z0-9.-]*$/i.test(value)) throw Error('Malformed deed reference')
      if (value && !/^0+$/.test(value)) deed[field] = value
    }
    if (deed.book && deed.page) {
      const ref = book + '/' + page
      if (seen.has(ref)) throw Error('Repeated or conflicting deed')
      seen.add(ref)
    }
    const facts = { ownership_transfer_date: day }
    if (
      +price > 0 &&
      !combined.test(
        [record.legal, record.parcel['Additional Info:'], record.parcel['Map Number:'], owner].join(' '),
      )
    )
      facts.purchase_price_amount = +price
    sales.push({ facts, deed })
  }
  return sales
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const pin = captures.find((c) => c.name === 'profileall-pub')?.request?.multiValueQueryString?.pin?.[0]
  if (!valid(pin) || captures.length !== modes.length) throw Error('Incomplete Delaware evidence')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, facts, key = type, mode = 'profileall_pub') {
    await writeJson(key, facts)
    await link(type + '_has_source_http_request', key, 'source_http_request_' + mode)
  }
  async function attach(type, facts, key = type, mode) {
    await emit(type, facts, key, mode)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const pages = {}
  let record
  for (const mode of modes) {
    const name = mode.replaceAll('_', '-')
    const req = captures.find((c) => c.name === name)?.request
    const expected = query(pin, mode),
      q = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.keys(req).length !== 3 ||
      Object.keys(q || {}).length !== 3 ||
      Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
    )
      throw Error('Unexpected Delaware parcel request')
    const $ = load(await readCapture(name))
    pages[mode] = $
    record = identify($, pin, mode, record)
    const source = 'source_http_request_' + mode
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents[name])
    await emit(
      'file',
      {
        name: 'Delaware County PA ' + pin + ' ' + mode,
        original_url: url + '?mode=' + mode + '&UseSearch=no&pin=' + pin,
      },
      'file_' + mode,
      mode,
    )
  }
  const { parcel, legal, address, year } = record
  const property = {
    parcel_identifier: pin,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  const usage = /^\d+ - (?:Taxable |Exempt )?(Residential|Commercial|Industrial|Agricultural)$/i.exec(
    parcel['Property Type:'],
  )
  if (usage) property.property_usage_type = usage[1][0].toUpperCase() + usage[1].slice(1).toLowerCase()

  await emit('property', property)
  for (const mode of modes) await link('property_has_file', 'property', 'file_' + mode)

  await attach('normalized_address', address)
  await attach('location', { township: null, range: null, section: null, block: null })
  const profile = pages.profileall_pub
  const sales = transfers(profile, record)
  for (const [i, { facts }] of sales.entries()) {
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', facts, key)
    // This data group has singular property and file edges. Every transfer
    // has its own link to the captured source request.
    if (i === 0) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file_profileall_pub')
    }
  }
  if (!sales.length) throw Error('No dated sale')
}
