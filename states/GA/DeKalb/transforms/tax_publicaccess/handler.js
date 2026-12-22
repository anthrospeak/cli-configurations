import * as cheerio from 'cheerio'
const pages = {
  land: 'land',
  values: 'value_history',
  profile: 'dek_profile',
  exemptions: 'dek_exemptions',
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const suffixes =
  'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
    ' ',
  )
function street(line, city, state, postal, unit) {
  const match = /^([1-9]\d*) (.+)$/.exec(line)
  const zip = /^([0-9]{5})(?:-(\d{4})?)?$/.exec(postal)
  const bad =
    /^(?:NONE|N\/?A|NO ADDRESS|NULL|UNKNOWN|UNASSIGNED|UNNAMED|UNINCORPORATED|TBD|VACANT|NOT AVAILABLE|NO NAME|NOT ASSIGNED|UNDEFINED|TBA|NO STREET|NOT FOUND|NOT APPLICABLE)$/i
  if (
    !match ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '\-]*$/.test(city) ||
    bad.test(city) ||
    (unit && (bad.test(unit) || !/^[A-Z0-9-]+$/.test(unit)))
  )
    throw invalidSourceRecord;
  const tokens = match[2].split(' ')
  const dir = (x) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(tokens.at(-1)) ? tokens.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === tokens.at(-1))
  if (!suffix) throw Error('Unsupported street suffix or unit')
  tokens.pop()
  const pre = dir(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some(dir) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|FLOOR|PO BOX)\b|#/.test(name)
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
function table($, name) {
  const el = $('table[id="' + name + '"]')
  if (el.length !== 1) throw Error('Missing or duplicate ' + name)
  return el
}
function fields($, name) {
  const data = Object.create(null)
  table($, name)
    .find('tr')
    .each((_, el) => {
      const key = clean($(el).children('td.DataletSideHeading').text())
      if (!key) return
      const cell = $(el).children('td.DataletData')
      if (key in data || cell.length !== 1) throw Error('Conflicting ' + name + ' field ' + key)
      cell.find('br').replaceWith(' ')
      data[key] = clean(cell.text())
    })
  return data
}
function rows($, name, headers) {
  const el = table($, name)
  el.find('td.DataletTopHeading br').replaceWith(' ')
  const read = (nodes) => nodes.toArray().map((td) => clean($(td).text()))
  if (read(el.find('td.DataletTopHeading')).join('|') !== headers)
    throw Error('Unexpected ' + name + ' headings')
  const list = []
  el.find('tr').each((_, tr) => {
    const cells = read($(tr).children('td.DataletData'))
    if (!cells.length) {
      if (!$(tr).find('td.DataletTopHeading').length && clean($(tr).text()))
        throw Error('Unrecognized ' + name + ' row')
      return
    }
    if (cells.length !== headers.split('|').length) throw Error('Incomplete ' + name + ' row')
    list.push(cells)
  })
  if (!list.length) throw Error('No ' + name + ' records')
  return list
}
function amount(raw) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(raw)) throw Error('Invalid dollar amount')
  return Number(raw.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, ...keys) {
    await writeJson(name, value)
    for (const key of keys)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + key)
  }
  const data = {},
    captures = input.captures.captures
  if (captures.length !== Object.keys(pages).length) throw invalidSourceRecord;
  let id, streetLine, year
  for (const [key, mode] of Object.entries(pages)) {
    const req = captures.find((c) => c.name === key)?.request
    const q = req?.multiValueQueryString
    if (
      req?.url !== 'https://publicaccess.dekalbtaxga.gov/datalets/datalet.aspx' ||
      req.method !== 'GET' ||
      Object.keys(q).length !== 3 ||
      q.mode.length !== 1 ||
      q.mode[0] !== mode ||
      q.UseSearch.length !== 1 ||
      q.UseSearch[0] !== 'no' ||
      q.pin.length !== 1 ||
      !/^\d{2} \d{3} \d{2} \d{3}$/.test(q.pin[0])
    )
      throw invalidSourceRecord;
    id ??= q.pin[0]
    const $ = cheerio.load(await readCapture(key))
    data[key] = $
    const line = clean($('td.DataletHeaderBottom[align=right]').text())
    streetLine ??= line
    year ??= $('#hdXTaxYr').attr('value')
    if (
      /^(?:0+|9+)$/.test(id.replace(/ /g, '')) ||
      /withheld by request|\bTEST PARCEL\b/i.test($('td.DataletHeaderBottom,.holder').text())
    )
      throw invalidSourceRecord;
    if (
      q.pin[0] !== id ||
      clean($('td.DataletHeaderTop').text()) !== 'PARID: ' + id ||
      !line ||
      streetLine !== line ||
      !/^\d{4}$/.test(year) ||
      Object.entries({ hdPin: id, hdXPin: id, hdMode: mode.toUpperCase(), hdXTaxYr: year }).some(
        ([field, v]) =>
          $('input[id="' + field + '"]').length !== 1 || $('#' + field).attr('value') !== v,
      )
    )
      throw invalidSourceRecord;
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    const doc = input.capture_documents?.[key]
    if (doc) await link('source_http_request_has_source_document', source, doc)
    const original_url = req.url + '?mode=' + mode + '&UseSearch=no&pin=' + encodeURIComponent(id)
    await entity('file', 'file_' + key, { name: 'DeKalb County ' + key, original_url }, key)
  }
  const parcel = fields(data.land, 'Parcel')
  if (parcel['Parcel ID'] !== id || parcel.Address !== streetLine || !('Unit' in parcel))
    throw invalidSourceRecord;
  const address = {
    ...street(parcel.Address, parcel.City, 'GA', parcel['Zip Code'], parcel.Unit),
    county_name: 'DeKalb',
  }
  await entity('normalized_address', 'normalized_address', address, 'land')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    zoning: parcel.Zoning === '-' ? null : parcel.Zoning || null,
  }
  if (/\bRESIDENTIAL\b/.test(parcel.Class)) property.property_usage_type = 'Residential'
  if (/^\d+$/.test(parcel['Living Units']))
    property.number_of_units = Number(parcel['Living Units'])
  await entity('property', 'property', property, 'land')
  await link('property_has_address', 'property', 'normalized_address')
  for (const key of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + key)
  // The schema requires this edge. The parcel page does not report PLSS coordinates.
  await entity(
    'location',
    'location',
    { block: null, township: null, range: null, section: null },
    'land',
  )
  await link('property_has_location', 'property', 'location')
  const appraised = rows(data.values, 'Appraised Values', 'Tax Year|Class|Land|Building|Total')
  const assessed = rows(data.values, 'Assessed Values', 'Tax Year|Class|Taxable Value')
  const bills = rows(
    data.profile,
    'Tax (Penalties and Interest Included through Current Date)',
    'Year|Cycle|Billed|Paid|Due',
  )
  function byYear(list) {
    const result = new Map()
    for (const row of list) {
      if (!/^\d{4}$/.test(row[0]) || result.has(row[0]))
        throw invalidSourceRecord;
      result.set(row[0], row)
    }
    return result
  }
  const assessment = byYear(assessed)
  const billTotal = bills.pop()
  if (
    billTotal[0] !== 'Total:' ||
    Math.round(amount(billTotal[2]) * 100) !==
      bills.reduce((s, r) => s + Math.round(amount(r[2]) * 100), 0)
  )
    throw invalidSourceRecord;
  const billed = byYear(bills)
  if (billed.size !== appraised.length || assessment.size !== appraised.length)
    throw Error('Incomplete assessment or billing history')
  const code = fields(data.profile, 'Parcel Information')['Exemption Codes']?.split('/')[0].trim()
  const exempt = clean(data.exemptions('.holder').text()) !== '-- No Data --'
  if (!billed.has(year) || code === undefined || Boolean(code) !== exempt)
    throw invalidSourceRecord;
  if (exempt) {
    const summary = rows(
      data.exemptions,
      'Exemption Summary',
      'Homestead Code|Homestead Exemption|Year Applied|Base Year|Frozen Base Value|Const. Exempt Amt|HOST/DME Exempt Amt|Freeze Exempt Amt|Total Exempt Amt',
    )
    if (
      summary.length !== 2 ||
      summary[0][0] !== code ||
      summary[1][0] !== 'Total:' ||
      summary[0][8] !== summary[1][8] ||
      Number(summary[0][2]) > Number(year)
    )
      throw invalidSourceRecord;
    await entity(
      'tax_exemption',
      'tax_exemption',
      {
        tax_year: Number(year),
        exemption_type: 'Homestead',
        exemption_value: amount(summary[0][8]),
      },
      'exemptions',
    )
  }
  await entity(
    'tax_authority',
    'tax_authority',
    {
      authority_name: 'DeKalb County',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    'profile',
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')

  for (const [y, [, cls, land, building, total]] of byYear(appraised)) {
    const a = assessment.get(y),
      b = billed.get(y)
    if (
      !a ||
      a[1] !== cls ||
      !b ||
      b[1] !== 'County' ||
      amount(land) + amount(building) !== amount(total)
    )
      throw invalidSourceRecord;
    // The Assessed Values table gives the gross assessment, before exemptions.
    const value = {
      tax_year: Number(y),
      property_building_amount: amount(building),
      property_land_amount: amount(land),
      property_market_value_amount: amount(total),
      property_assessed_value_amount: amount(a[2]),
      yearly_tax_amount: amount(b[2]),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const ref = 'tax_' + y
    await entity('tax', ref, value, 'values', 'profile')
    await link('property_has_tax', 'property', ref)
    await link('tax_has_file', ref, 'file_values')
    await link('tax_has_file', ref, 'file_profile')
    if (y === year) await link('tax_has_authority', ref, 'tax_authority')
    if (exempt && y === year) await link('tax_has_exemptions', ref, 'tax_exemption')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["residential","sale#","sales"])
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
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
