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
function years($) {
  const result = []
  $('input[onclick]').each((_, node) => {
    const year = $(node)
      .attr('onclick')
      .match(/RPSearchValueHistory\.asp\?yr=(\d{4})'/)?.[1]
    if (year) result.push(year)
  })
  if (new Set(result).size !== result.length || result.some((y) => !/^20\d\d$/.test(y)))
    throw Error('Ambiguous tax history links')
  return result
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
  function roll(doc, year, cardView) {
    const found = doc('table').filter((_, el) =>
      /Tax Roll Values/.test(text(doc(el).find('caption'))),
    )
    if (!found.length && cardView && /valued with parcel/i.test(text(doc('body')))) return null
    const caption = text(found.find('caption'))
    if (!caption.startsWith(year + ' ') || !caption.endsWith('as of January 1, ' + year))
      throw invalidSourceRecord;
    const data = rows(doc, found, (cardView ? 'Approach' : '') + '|County|City|School|Other')
    if (data.length < 3) throw Error('Incomplete roll')
    if (data.every((r) => r.values.slice(1).every((v) => !v))) return null
    const totals = {},
      relief = []
    for (const {
      values: [label, ...columns],
    } of data) {
      const kind = label.match(/\b(Just Value|Assessed Value|Taxable Value|Exemption)\b/)?.[1]
      if (!kind) throw Error('Unknown tax row ' + label)
      const amounts = columns.map(amount)
      if (kind === 'Exemption') relief.push({ label, amounts })
      else if (totals[kind]) throw Error('Duplicate valuation')
      else totals[kind] = amounts
    }
    const market = totals['Just Value'],
      assessed = totals['Assessed Value'],
      taxable = totals['Taxable Value']
    if (
      !market ||
      !assessed ||
      !taxable ||
      taxable.some((v, i) => v + relief.reduce((sum, r) => sum + r.amounts[i], 0) !== assessed[i])
    )
      throw Error('Inconsistent assessment and exemption totals')
    return { market, assessed, taxable, relief }
  }
  const initial = years($)
  if (initial.length !== 1 || !docs.has('year-' + initial[0])) throw invalidSourceRecord;
  const current = initial[0]
  const linked = years(docs.get('year-' + current))
  if (!linked.includes(current) || docs.size !== linked.length + 1)
    throw Error('Incomplete history captures')
  const summary = roll($, current, true)
  let mapped = 0
  for (const year of linked) {
    const key = 'year-' + year,
      doc = docs.get(key)
    if (!doc || text(doc('h1')) !== 'Value History for ' + id + ' for the ' + year + ' Tax Roll')
      throw invalidSourceRecord;
    const data = roll(doc, year, false)
    if (
      year === current &&
      (!!summary !== !!data ||
        (data &&
          ['market', 'assessed', 'taxable'].some((k) => summary[k].join() !== data[k].join())))
    )
      throw invalidSourceRecord;
    if (!data) continue
    const { market, assessed, taxable } = data,
      tax = 'tax_' + year
    await emit(
      'tax',
      {
        tax_year: +year,
        property_market_value_amount: market[0],
        property_assessed_value_amount: assessed[0],
        property_exemption_amount: assessed[0] - taxable[0],
        property_taxable_value_amount: taxable[0],
        county_taxable_value_amount: taxable[0],
        city_taxable_value_amount: taxable[1],
        school_taxable_value_amount: taxable[2],
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      tax,
      key,
    )
    await link('property_has_tax', 'property', tax)
    await link('tax_has_source_http_request', tax, source('card'))
    mapped++
    await link('tax_has_file', tax, 'file')
    if (year === current && summary.relief.length) {
      // Tax accepts a single exemption relationship. The card enumerates the components.
      await emit('tax_exemption', {
        tax_year: +year,
        exemption_value: assessed[0] - taxable[0],
        taxable_value_amount: taxable[0],
      })
      await link('tax_has_exemptions', tax, 'tax_exemption')
    }
  }
  if (!mapped) throw Error('No separate assessments for this parcel')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
