import { load } from 'cheerio'
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (v) => clean(v).toUpperCase()
const unknown =
  /\b(?:TBD|TBA|UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|N A|NA|NO ADDRESS|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NO STREET|NO LOCATION|NO SITUS|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|UNLISTED|EXEMPT|WITHHELD|CONFIDENTIAL|REDACTED|RESTRICTED|VACANT|MULTIPLE|PO BOX|PRIVATE|PENDING|TEST|INVALID|X{2,})\b/
function address(line, locality) {
  const city = upper(locality).match(/^([A-Z][A-Z '-]+) (33[89]\d\d|342\d\d)(?:-(\d{4}))?$/)
  const street = upper(line)
    .replace(/\./g, '')
    .match(
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:- )?(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
    )
  if (
    !city ||
    !street ||
    unknown.test(upper(line + ' ' + locality)) ||
    /\b(?:UNIT|BLDG|APT|STE|SUITE|OR|AND|N|S|E|W|NE|NW|SE|SW)\b/.test(street[3]) ||
    !/[A-Z]/.test(street[3]) ||
    /^0+$/.test(street[6] || '')
  )
    throw invalidSourceRecord;
  const suffix = street[4] === 'AV' ? 'AVE' : street[4]
  return {
    street_number: street[1],
    street_pre_directional_text: street[2] || null,
    street_name: street[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: street[5] || null,
    unit_identifier: street[6] || null,
    route_number: null,
    city_name: city[1],
    postal_code: city[2],
    plus_four_postal_code: city[3] || null,
    state_code: 'FL',
    county_name: 'Charlotte',
    country_code: 'US',
  }
}
const base = 'https://www.ccappraiser.com/'
const text = (node) => clean(node.text())
function parcel(id) {
  if (typeof id !== 'string' || !/^(?!0+$)\d{12}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function card($, id) {
  parcel(id)
  if (
    text($('h1')) !== 'Property Record Information for ' + id ||
    text($('title')) !==
      'Charlotte County Property Appraiser - Real Property Record Card for ' + id ||
    $('meta[name="description"]').attr('content') !==
      'Charlotte County Property Appraiser - Real Property Record Card for Parcel ' + id
  )
    throw invalidSourceRecord;
  function field(label) {
    const labelNode = $('strong').filter((_, el) => text($(el)) === label + ':')
    if (labelNode.length !== 1) throw Error('Missing or repeated ' + label)
    return text(labelNode.parent().next())
  }
  if (
    $('strong')
      .filter((_, el) => text($(el)) === 'Property Address:')
      .parent()
      .next()
      .find('br').length > 1
  )
    throw invalidSourceRecord;
  const site = address(field('Property Address'), field('Property City & Zip'))
  const use = upper(field('Current Use'))
  if (use.includes('CONDOMINIUM') && !site.unit_identifier) throw invalidSourceRecord;
  return { site, use, field }
}
function amount(s) {
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(s))
    throw Error('Malformed dollar amount ' + s)
  return Number(s.slice(1).replace(/,/g, ''))
}
function rows($, table, header) {
  if (table.length !== 1) throw Error('Missing or repeated table: ' + header)
  const data = []
  table.find('tr').each((_, el) => {
    const cells = $(el).children('th,td')
    data.push({ cells, values: cells.toArray().map((c) => text($(c))) })
  })
  if (
    data.shift()?.values.join('|') !== header ||
    data.some((r) => r.values.length !== header.split('|').length)
  )
    throw Error('Changed columns: ' + header)
  return data
}
function table($, title, header) {
  const found = $('table').filter((_, t) => text($(t).find('caption')) === title)
  return found.length ? rows($, found, header).map((r) => r.values) : []
}
function date(value) {
  const m = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m || +m[3] < 1800) throw Error('Invalid transfer date')
  const iso = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
  return iso
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const id = parcel(captures[0]?.request?.multiValueQueryString?.acct?.[0])
  if (input.captures.request_identifier != null && input.captures.request_identifier !== id)
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = (name) => 'source_http_request_' + name.replace('-', '_')
  async function emit(type, fields, name = type, origin = 'card') {
    await writeJson(name, fields)
    await link(type + '_has_source_http_request', name, source(origin))
  }
  const docs = new Map()
  for (const { name, request } of captures) {
    const main = name === 'card'
    const query = request?.multiValueQueryString
    const key = main ? 'acct' : 'yr'
    if (
      docs.has(name) ||
      (!main && !/^year-20\d\d$/.test(name)) ||
      request?.method !== 'GET' ||
      request.url !== base + (main ? 'show_parcel.asp' : 'RPSearchValueHistory.asp') ||
      Object.keys(query || {}).join() !== key ||
      !Array.isArray(query[key]) ||
      query[key].length !== 1 ||
      query[key][0] !== (main ? id : name.slice(5))
    )
      throw invalidSourceRecord;
    docs.set(name, load(await readCapture(name)))
    await writeJson(source(name), request)
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    )
  }
  const $ = docs.get('card')
  const { site, use, field } = card($, id)
  await emit('normalized_address', site)
  const url = base + 'show_parcel.asp?acct=' + id
  if (input.captures.sourceUrl !== url) throw invalidSourceRecord;
  await emit('file', { name: 'Charlotte property record ' + id, original_url: url })
  const legalNode = $('strong').filter((_, n) => text($(n)) === 'Long Legal:')
  if (legalNode.length !== 1) throw Error('Ambiguous legal description')
  const legal = text(legalNode.parent()).replace(/^Long Legal:\s*/, '')
  const str = field('Section/Township/Range').match(/^(\d\d?)-(\d\d)-(\d\d)$/)
  const plat = legal.match(
    /^([A-Z][A-Z '-]+?) (?:SEC|UN|PHASE)\s*\d+ (?:BLK\s*(\d+) )?(?:LT|LOT)\s*(\d+)\b(?!\s*(?:&|AND|THRU|-))/,
  )
  await emit('location', {
    section: str?.[1] || null,
    township: str?.[2] || null,
    range: str?.[3] || null,
    block: plat?.[2] || null,
    lot: plat?.[3] || null,
  })
  const buildings = table(
    $,
    'Building Information',
    'Building Number|Description|Quality|Building Use|Year Built|Year Cond|Floors|Rooms|Bedrooms|Plumbing Fixtures|Area|A/C Area|Total Area',
  )
  if (new Set(buildings.map((b) => b[0])).size !== buildings.length)
    throw Error('Repeated building number')
  const residential = buildings.filter((b) =>
    /SINGLE FAMILY|MODULAR HOME|MOBILE HOME|DUPLEX|TOWNHOUSE/i.test(b[1]),
  )
  const main =
    buildings.length === 1 ? buildings[0] : residential.length === 1 ? residential[0] : null
  const year = (s) => (/^(?:18|19|20)\d\d$/.test(s) ? +s : undefined)
  const single = /SINGLE FAMILY/.test(use)
  const condo = /CONDOMINIUM/.test(use)
  const vacant = /^VACANT\b/.test(use)
  const propertyType = vacant
    ? 'VacantLand'
    : condo
      ? 'Condominium'
      : single
        ? 'SingleFamily'
        : /DUPLEX/.test(use)
          ? 'Duplex'
          : /TOWNHOUSE/.test(use)
            ? 'Townhouse'
            : /MOBILE HOME/.test(use)
              ? 'MobileHome'
              : buildings.length
                ? 'Building'
                : 'LandParcel'
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: propertyType,
    subdivision: plat?.[1],
    property_usage_type:
      /RESIDENTIAL|SINGLE FAMILY|DUPLEX|TOWNHOUSE|MOBILE HOME|RESIDENTIAL CONDOMINIUM/.test(use)
        ? 'Residential'
        : /COMMERCIAL/.test(use)
          ? 'Commercial'
          : /GRAZINGLAND/.test(use)
            ? 'GrazingLand'
            : undefined,
    ownership_estate_type: condo ? 'Condominium' : undefined,
    structure_form: /MODULAR HOME/.test(use)
      ? 'Modular'
      : /MOBILE HOME/.test(use)
        ? 'MobileHome'
        : /DUPLEX/.test(use)
          ? 'Duplex'
          : undefined,
    property_structure_built_year: year(main?.[4]),
    property_effective_built_year: year(main?.[5]),
    zoning: field('Zoning Code') || undefined,
    build_status:
      vacant && !buildings.length
        ? 'VacantLand'
        : year(main?.[4]) && !vacant
          ? 'Improved'
          : undefined,
    area_under_air: main && /^[1-9]\d+$/.test(main[11]) ? main[11] : undefined,
    total_area:
      buildings.length && buildings.every((b) => /^[1-9]\d+$/.test(b[12]))
        ? String(buildings.reduce((sum, b) => sum + Number(b[12]), 0))
        : undefined,
  })
  for (const [type, name] of [
    ['address', 'normalized_address'],
    ['location', 'location'],
    ['file', 'file'],
  ])
    await link('property_has_' + type, 'property', name)
  const saleTable = $('table').filter((_, t) => text($(t).find('th').first()) === 'Date')
  const sales = saleTable.length
    ? rows(
        $,
        saleTable,
        'Date|Book/Page|Instrument Number|Selling Price|Sales code|Qualification/Disqualification Code',
      )
    : []
  if (!sales.length) throw noPublishedTransfer;
  if (docs.size !== 1) throw Error('Unexpected captures')
  const instruments = new Set()
  for (const [index, { cells, values }] of sales.entries()) {
    const [day, ref, number, price, code] = values
    const when = date(day)
    const bookPage = ref.match(/^(\d+)\/(\d+)$/)
    const instrument = /^0*$/.test(number) ? undefined : number
    if (
      (instrument && (!/^\d+$/.test(instrument) || instruments.has(instrument))) ||
      (ref && !bookPage)
    )
      throw invalidSourceRecord;
    if (instrument) instruments.add(instrument)
    const urls = cells
      .find('a')
      .toArray()
      .map((n) => $(n).attr('href'))
      .filter((u) =>
        u?.startsWith(
          'https://recording.charlotteclerk.com/Render/ViewPADocument?inApp=PA&inDocumentId=',
        ),
      )
    if (new Set(urls).size > 1) throw Error('Conflicting recorded document links')
    const value = price ? amount(price) : undefined
    const sale = 'sales_history_' + index
    await emit(
      'sales_history',
      {
        ownership_transfer_date: when,
        purchase_price_amount: /MULTI/i.test(code) ? undefined : value,
      },
      sale,
    )
    // The Sales History group has one primary sale edge. Retain every historical
    // row and its document even if post-hash equal date and price values coincide.
    if (!index) await link('property_has_sales_history', 'property', sale)
    if (index && when > date(sales[0].values[0])) throw invalidSourceRecord;
    const book = bookPage && !/^0+$/.test(bookPage[1]) ? bookPage[1] : undefined
    const page = bookPage && !/^0+$/.test(bookPage[2]) ? bookPage[2] : undefined
    const file = 'file_sale_' + index
    await emit(
      'file',
      {
        name:
          'Charlotte sale ' +
          when +
          (instrument ? ' instrument ' + instrument : '') +
          (book && page ? ' book ' + book + ' page ' + page : ''),
        original_url: urls[0] || url,
      },
      file,
    )
    await link('property_has_file', 'property', file)
    if (!index) await link('sales_history_has_file', sale, file)
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["year-#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
