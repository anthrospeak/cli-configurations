import { load } from 'cheerio'
const root = 'https://www.arcountydata.com/'
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const idPattern = /^\d{2}-\d{5}-\d{3}$/
const body = (id) => 'ParcelNumber=' + id + '&searchCounties=Benton&search=Search'
function findResult($, id) {
  const a = $('a[href*="parcel_sponsor.asp?"]')
  const key = /^parcel_sponsor\.asp\?item=([A-F0-9]+)&Page=1&countycode=BENTAX$/.exec(
    a.attr('href') ?? '',
  )
  if (
    a.length !== 1 ||
    tidy(a.text()) !== id ||
    !key ||
    !/Parcels Returned:\s*1\b/.test(tidy($('body').text()))
  )
    throw invalidSourceRecord;
  const cells = a.closest('tr').children('td')
  const site =
    cells
      .eq(3)
      .html()
      ?.split(/<br\s*\/?>/i)
      .map(tidy)
      .filter(Boolean) ?? []
  if (
    site[0] !== 'Benton County' ||
    site.length < 2 ||
    site.length > 3 ||
    !/^[1-9]\d*[A-Z]?\s/i.test(site[1])
  )
    throw invalidSourceRecord;
  return { item: key[1], street: site[1], city: site[2] || '', kind: tidy(cells.eq(2).text()) }
}
function checkDetail($, id, hit) {
  function value(label) {
    const cell = $('td')
      .filter((i, t) => tidy($(t).text()) === label)
      .next('td')
    if (cell.length !== 1) throw Error('Expected one ' + label)
    return cell
  }
  if (
    tidy(value('Parcel Number:').text()) !== id ||
    tidy(value('County Name:').text()) !== 'Benton County'
  )
    throw invalidSourceRecord;
  const site = value('Property Address:').clone()
  site.find('a').remove()
  const parts = site
    .html()
    .split(/<br\s*\/?>/i)
    .map(tidy)
    .filter(Boolean)
  // Rural records can end immediately after the numbered street.
  if (!hit.city && parts.length <= 2 && parts.at(-1) === hit.street)
    return { street: hit.street, city: '' }
  const region = parts.pop()?.match(/^(.*?),?\s*\bAR(?:\s+(\d{5})(?:-(\d{4}))?)?$/)
  const street = parts.pop()
  if (
    !region ||
    parts.length > 1 ||
    street !== hit.street ||
    tidy(region[1]) !== hit.city ||
    /\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|NO ADDRESS|VACANT|UNNAMED|UNAVAILABLE)\b/i.test(street)
  )
    throw invalidSourceRecord;
  return { street, city: hit.city, zip: region[2], plus: region[3] }
}
const suffixes =
  'Ave Blvd Cir Ct Cv Crk Dr Expy Grv Hts Hwy Ln Loop Pass Pkwy Pl Plz Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing Walk Aly Bnd Vw Hl Gln Mnr Mdw Vly Park Lndg Spgs Lk Pike Path Row Byp'.split(
    ' ',
  )
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
function situs(line, city, zip, plus) {
  let raw = tidy(line).toUpperCase()
  if (
    /\b(?:NULL|NONE|UNKNOWN|TBD|VACANT|NO ADDRESS|UNASSIGNED|UNNAMED|UNAVAILABLE|MULTIPLE|NOT ASSIGNED|UNDETERMINED|P\.?O\.? BOX)\b/.test(
      raw,
    )
  )
    throw invalidSourceRecord;
  const unit = raw.match(/\s+(?:#\s*|(?:UNIT|APT|STE|SUITE)\s+#?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/)
  if (unit) raw = raw.slice(0, unit.index)
  if (/\b(?:UNIT|APT|STE|SUITE|BLDG|BUILDING)\b|[^A-Z0-9 '-]/.test(raw)) throw invalidSourceRecord;
  const tokens = raw.split(' ')
  const number = tokens.shift()
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const long = {
    STREET: 'ST',
    ROAD: 'RD',
    DRIVE: 'DR',
    COURT: 'CT',
    AVENUE: 'AVE',
    CIRCLE: 'CIR',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TERRACE: 'TER',
    PLACE: 'PL',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
  }
  const last = tokens.at(-1)
  const suffix = suffixes.find((s) => s.toUpperCase() === (long[last] || last))
  if (suffix) tokens.pop()
  const town = tidy(city).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !tokens.length ||
    tokens.some((t) => direction.test(t)) ||
    !/[A-Z]/.test(tokens.join(' ')) ||
    /^(?:UNKNOWN|NULL|TBD|NONE)$/.test(town) ||
    !/^[A-Z '-]*$/.test(town) ||
    (zip && (!/^\d{5}$/.test(zip) || zip === '00000')) ||
    (plus && !/^\d{4}$/.test(plus))
  )
    throw Error('Invalid site components')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: tokens.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
    city_name: town || null,
    county_name: 'Benton',
    state_code: 'AR',
    country_code: 'US',
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
  }
}
function writer({ input, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function evidence(key, request) {
    await writeJson('request_' + key, request)
    await link('source_http_request_has_source_document', 'request_' + key, input.capture_documents[key])
  }
  async function emit(type, name, data, ...keys) {
    await writeJson(name, data)
    for (const key of keys) await link(type + '_has_source_http_request', name, 'request_' + key)
  }
  return { link, evidence, emit }
}
function amount(s) {
  if (!s) return null
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) throw Error('Unexpected amount ' + s)
  return Number(s.replace(/,/g, ''))
}
async function card(ctx) {
  const { input, readCapture } = ctx
  const captures = input.captures.captures
  const search = captures.find((c) => c.name === 'search')?.request
  const detail = captures.find((c) => c.name === 'card')?.request
  const id = /^ParcelNumber=([\d-]+)&/.exec(search?.body)?.[1]
  if (
    captures.length !== 2 ||
    !idPattern.test(id) ||
    search.method !== 'POST' ||
    search.url !== root + 'results_sponsor.asp' ||
    search.body !== body(id) ||
    Object.keys(search.multiValueQueryString ?? {}).length ||
    detail?.method !== 'GET' ||
    detail.url !== root + 'parcel_sponsor.asp'
  )
    throw invalidSourceRecord;
  const hit = findResult(load(await readCapture('search')), id)
  const q = detail.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== 3 ||
    ['item', 'Page', 'countycode'].some(
      (k, i) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== [hit.item, '1', 'BENTAX'][i],
    )
  )
    throw Error('Wrong assessor detail request')
  const $ = load(await readCapture('card'))
  const site = checkDetail($, id, hit)
  const header = $('h2 small a[href*="maps.google.com/maps?q="]')
  const printed = tidy(
    [
      site.street,
      site.city ? site.city + ',' : ',',
      'AR',
      site.zip && site.zip + (site.plus ? '-' + site.plus : ''),
    ]
      .filter(Boolean)
      .join(' '),
  ).replace(/ +,/g, ',')
  if (header.length) {
    const visible = tidy(header.clone().find('br').replaceWith(' ').end().text()).replace(/ +,/g, ',')
    if (
      header.length !== 1 ||
      (visible !== printed && !(!site.city && !site.zip && visible === site.street))
    )
      throw invalidSourceRecord;
  }
  const address = situs(site.street, site.city, site.zip, site.plus)
  function fields(label) {
    return $('td')
      .filter((i, t) => tidy($(t).text()) === label)
      .map((i, c) => tidy($(c).next('td').text()))
      .get()
  }
  function field(label) {
    const values = fields(label)
    if (values.length > 1) throw Error('Ambiguous ' + label)
    return values[0] || null
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: field('Legal Description:'),
    subdivision: field('Subdivision:'),
  }
  if (/PLEASE UPDATE RECORDS|SHOULD BE LOOKED AT/i.test(property.property_legal_description_text))
    property.property_legal_description_text = null
  const usage = { RES: 'Residential', COM: 'Commercial', IND: 'Industrial' }[hit.kind]
  if (usage) property.property_usage_type = usage
  const occupancy = fields('Occupancy Type:')
  if (occupancy.length === 1) {
    const type = {
      'Single Family': 'SingleFamily',
      Duplex: 'Duplex',
      Condominium: 'Condominium',
      Townhouse: 'Townhouse',
      'Mobile Home': 'MobileHome',
    }[occupancy[0]]
    if (type) property.property_type = type
    const built = field('Year Built:')
    if (/^(?:18|19|20)\d{2}$/.test(built) && +built <= new Date().getUTCFullYear())
      property.property_structure_built_year = +built
    const area = amount(field('Living Area Total SF'))
    if (area >= 10) property.livable_floor_area = String(area)
    if (area > 0 || property.property_structure_built_year) property.build_status = 'Improved'
  }
  const { link, emit, evidence } = writer(ctx)
  await evidence('search', search)
  await evidence('card', detail)
  await emit('property', 'property', property, 'search', 'card')
  await emit('normalized_address', 'address', address, 'search', 'card')
  await link('property_has_address', 'property', 'address')
  const str = field('Sec-Twp-Rng:')?.match(/^(\d+[A-Z]?)-(\d+[A-Z]?)-(\d+[A-Z]?)$/)
  const lb = field('Lot/Block:')?.match(/^([^/]*)\/([^/]*)$/)
  const location = {
    section: str?.[1] || null,
    township: str?.[2] || null,
    range: str?.[3] || null,
    lot: tidy(lb?.[1]) || null,
    block: tidy(lb?.[2]) || null,
  }
  if (Object.values(location).some(Boolean)) {
    await emit('location', 'location', location, 'card')
    await link('property_has_location', 'property', 'location')
  }
  await emit(
    'file',
    'file',
    {
      name: 'Benton County assessment ' + id,
      original_url: detail.url + '?item=' + hit.item + '&Page=1&countycode=BENTAX',
    },
    'card',
  )
  await link('property_has_file', 'property', 'file')
  function table(header) {
    const rows = $('table')
      .toArray()
      .map((t) =>
        $(t)
          .find('tr')
          .toArray()
          .map((tr) =>
            $(tr)
              .children('th,td')
              .toArray()
              .map((td) => tidy($(td).text())),
          ),
      )
      .filter((t) => t[0]?.join('|') === header)
    if (rows.length !== 1) throw invalidSourceRecord;
    return rows[0].slice(1)
  }
  return { table, link, emit, field }
}
async function mapPreparedRecord(ctx) {
  const { table, link, emit, field } = await card(ctx)
  const rows = table('Entry|Appraised|Assessed')
  function values(name, n = 3) {
    const found = rows.filter((r) => r[0] === name + ':')
    if (found.length !== 1 || found[0].length !== n) throw Error('Missing or ambiguous ' + name)
    return found[0]
  }
  const year = values('Assessment Year', 2)[1]
  if (!/^(?:19|20)\d\d$/.test(year)) throw invalidSourceRecord;
  const land = amount(values('Land')[1])
  const building = amount(values('Improvements')[1])
  const total = amount(values('Total Value')[1])
  const assessed = amount(values('Total Value')[2])
  const taxable = amount(values('Taxable Value')[2])
  const rate = amount(values('Millage')[2])
  if (
    assessed === null ||
    total === null ||
    (land !== null && building !== null && Math.abs(land + building - total) > 1) ||
    (rate !== null && rate >= 1)
  )
    throw Error('Conflicting assessment values or rate units')
  const tax = {
    tax_year: Number(year),
    property_building_amount: building,
    property_market_value_amount: total,
    property_assessed_value_amount: assessed,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (land !== null) tax.property_land_amount = land
  if (taxable !== null) tax.property_taxable_value_amount = taxable
  // AIS prints the decimal tax factor. Elephant specifies dollars per thousand.
  if (rate !== null) tax.millage_rate = Number((rate * 1000).toFixed(8))
  await emit('tax', 'tax', tax, 'card')
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_file', 'tax', 'file')
  // A credit is applied against taxes, not against assessed property value.
  const credit = rows.filter((r) => r[0] === 'Homestead Credit:')
  if (credit.length) {
    const value = /^\(\$([\d,]+\.\d{2})\)$/.exec(credit[0].at(-1))
    if (!value || credit.length !== 1 || field('Homestead Parcel?:') !== 'Yes')
      throw invalidSourceRecord;
    await emit(
      'tax_exemption',
      'homestead',
      { tax_year: tax.tax_year, exemption_type: 'Homestead', exemption_value: amount(value[1]) },
      'card',
    )
    await link('tax_has_exemptions', 'tax', 'homestead')
  }
  const district = field('School District:')
  if (district && /^[A-Z0-9]+\s+[A-Z]/.test(district)) {
    await emit(
      'tax_authority',
      'district',
      {
        authority_name: district,
        authority_category: 'School District',
        authority_account_identifier: null,
      },
      'card',
    )
    await link('property_has_tax_authority', 'property', 'district')
    await link('tax_has_authority', 'tax', 'district')
  }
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
