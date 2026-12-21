// Lee County Tax Administration, NC. One parcel, current roll and its own linked cards.
const modes = ['profileall', 'full_legal', 'value_history', 'dweldat_main']
const url = 'https://taxaccess.leecountync.gov/pt/datalets/datalet.aspx'
const valid = (id) => typeof id === 'string' && /^(?!0+$|9+$)\d{12}$/.test(id)
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function fields($, name) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or conflicting ' + name)
  const result = Object.create(null)
  table.find('tr').each((_, row) => {
    const cells = $(row).children('td')
    if (cells.length !== 2 || !cells.eq(1).hasClass('DataletData')) return
    const label = clean(cells.eq(0).text()).replace(/:$/, '')
    const value = clean(cells.eq(1).text())
    if (!label) {
      if (value && Object.hasOwn(result, 'Notes')) result.Notes += ' ' + value
      return
    }
    if (Object.hasOwn(result, label)) throw Error('Repeated ' + name + ' field ' + label)
    result[label] = value
  })
  return result
}
const invalid =
  /\b(?:NO ADDRESS|NO NAME|NO STREET|UNKNOWN|UNASSIGNED|UNNAMED|TBD|VACANT|MISSING|TEST|VARIOUS|UNDEFINED|NONE|NULL|N A|NA|UNK|MULTIPLE|ADDRESS|NOT ASSIGNED|P O BOX|PO BOX|AND|OR|UNAVAILABLE|REDACTED|X+)\b/i
function address(line, unit) {
  const match =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z][A-Z '.-]+?)(?: (?:#|APT |UNIT |STE |SUITE )([A-Z0-9-]+))?$/.exec(line)
  if (
    !match ||
    /^99999/.test(match[1]) ||
    invalid.test(line) ||
    invalid.test(unit) ||
    (unit && match[3] && unit !== match[3])
  )
    throw invalidSourceRecord;
  unit = unit || match[3] || ''
  if (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) throw invalidSourceRecord;
  const parts = match[2].split(' ')
  const dir = (x) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'St Way Pl Dr Cir Ln Ct Ave Pkwy Rd Blvd Trl Hwy Ter Trce Run Bnd Path Loop Walk Pt Cv Sq Xing Rdg Ext Gln Plz Pass Lndg'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const pre = dir(parts[0]) ? parts.shift() : null
  if (
    !parts.length ||
    parts.some(
      (x) =>
        dir(x) ||
        /^(?:APT|UNIT|STE|SUITE|LOT|BLDG|BUILDING|BOX|DR|LN|RD|CT|AVE|STREET|ROAD|DRIVE|LANE|COURT|CIRCLE)$/.test(
          x,
        ),
    ) ||
    (!suffix && parts.length < 2)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Lee',
    state_code: 'NC',
    street_number: match[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unit || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function verify($, id, mode, n, roll) {
  const year = $('#hdTaxYear').attr('value')
  const header = clean($('td.DataletHeaderBottom[align=right]').text())
  if (
    !valid(id) ||
    !/^20\d\d$/.test(year) ||
    !clean($('title').text()).includes('Lee County Tax Administration') ||
    clean($('td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + id ||
    !header ||
    /withheld|protected by request|test parcel/i.test($('.holder').text())
  )
    throw invalidSourceRecord;
  for (const [k, v] of Object.entries({
    hdPin: id,
    hdXPin: id,
    hdJur: '000',
    hdMode: mode.toUpperCase(),
    hdCard: String(n),
    hdTaxYear: year,
  })) {
    const f = $('input[id="' + k + '"]')
    if (f.length !== 1 || f.attr('value') !== v) throw Error('Conflicting ' + k)
  }
  if (mode === 'profileall') {
    const p = fields($, 'Parcel')
    if (p['ParID / PIN'] !== id + ' /' || p['Tax Year'] !== year) throw invalidSourceRecord;
    roll.year = year
    roll.header = header
    roll.street = fields($, 'Legal')['Physical Address']
    if (
      !/^[1-9]\d* /.test(roll.street) ||
      invalid.test(roll.street) ||
      !(header === roll.street || header.startsWith(roll.street + ' '))
    )
      throw invalidSourceRecord;
  }
  if (year !== roll.year || header !== roll.header) throw invalidSourceRecord;
  if (mode === 'full_legal') {
    const d = fields($, 'Legal Description')
    const street = d['Property Address']
    // Full Legal joins a house-number suffix that Summary prints separately.
    if (
      !street ||
      !(street === roll.street || street === roll.street.replace(/^(\d+) ([A-Z]) /, '$1$2 ')) ||
      d['Condo Bldg #'] ||
      (d['Unit #'] && d['Condo Unit #'] && d['Unit #'] !== d['Condo Unit #'])
    )
      throw invalidSourceRecord;
    const unit = d['Unit #'] || d['Condo Unit #']
    if (clean([roll.street, d['Unit Desc'], d['Unit #']].filter(Boolean).join(' ')) !== header)
      throw invalidSourceRecord;
    roll.address = address(street, unit)
  }
}
// Follow the displayed same-parcel navigation only.
function next($, id, mode, n, year) {
  const arrows = $('a.NavArrows[title="next page"]')
  const pages = [...clean($('.holder').text()).matchAll(/\b(\d+) of (\d+)\b/g)]
  if (!arrows.length && !pages.length && n === 1) return null
  if (
    pages.length !== 1 ||
    +pages[0][1] !== n ||
    +pages[0][2] < n ||
    arrows.length !== Number(+pages[0][2] > n)
  )
    throw Error('Broken card sequence')
  if (!arrows.length) return null
  const a =
    /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=000&taxyr=(\d{4})&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(
      arrows.attr('href'),
    )
  if (!a || a[1] !== mode || a[2] !== id || a[3] !== year || +a[4] !== n + 1 || a[5] !== a[7])
    throw invalidSourceRecord;
  return { jur: ['000'], taxyr: [year], card: [a[4]], item: [a[5]], State: [a[6]], items: [a[7]] }
}
async function pages(id, read) {
  const roll = {},
    records = {}
  for (const mode of modes) {
    records[mode] = []
    let extra = {}
    for (let n = 1; extra; n++) {
      const key = mode.replaceAll('_', '') + (n === 1 ? '' : n)
      const $ = await read(key, { mode: [mode], UseSearch: ['no'], pin: [id], ...extra })
      verify($, id, mode, n, roll)
      extra = next($, id, mode, n, roll.year)
      records[mode].push({ key, $ })
    }
  }
  return { roll, records }
}

import * as cheerio from 'cheerio'
function grid($, name, columns) {
  const t = $('table[id="' + name + '"]')
  if (t.length !== 1) throw Error('Expected one ' + name + ' table')
  const rows = []
  t.find('tr').each((_, r) => {
    const cells = $(r)
      .children('td')
      .toArray()
      .map((c) => clean($(c).text()))
    if (cells.some(Boolean)) rows.push(cells)
  })
  if (
    rows.shift()?.join('|') !== columns ||
    !rows.length ||
    rows.some((r) => r.length !== columns.split('|').length)
  )
    throw invalidSourceRecord;
  return rows
}
function amount(s) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)) throw Error('Invalid amount ' + s)
  const n = Number(s.replaceAll(',', ''))
  if (!Number.isSafeInteger(n)) throw Error('Amount out of range')
  return n
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  let seq = 0,
    count = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function entity(type, key, value, ...sources) {
    await writeJson(key, value)
    for (const source of sources)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  }
  const captures = input.captures.captures
  const id = captures.find((c) => c.name === 'profileall')?.request?.multiValueQueryString?.pin?.[0]
  if (
    !valid(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { records, roll } = await pages(id, async (key, query) => {
    const req = captures.find((c) => c.name === key)?.request,
      q = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.keys(query).some((k) => JSON.stringify(q[k]) !== JSON.stringify(query[k]))
    )
      throw Error('Missing or conflicting capture ' + key)
    count++
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    if (input.capture_documents?.[key])
      await link('source_http_request_has_source_document', source, input.capture_documents[key])
    const original_url =
      url +
      '?' +
      Object.entries(q)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
        .join('&')
    await entity('file', 'file_' + key, { name: 'Lee County NC ' + id + ' ' + key, original_url }, key)
    return cheerio.load(await readCapture(key))
  })
  if (count !== captures.length) throw invalidSourceRecord;
  const { year } = roll,
    profile = records.profileall[0].$,
    legal = fields(records.full_legal[0].$, 'Legal Description')
  const description = fields(profile, 'Description'),
    owners = fields(profile, 'Owner')
  const vacant = ['VACANT', 'VACANT LND'].includes(legal['Unit Desc'])
  if (legal['Legal Desc 1'] !== fields(profile, 'Legal')['Legal Description 1'])
    throw Error('Conflicting legal descriptions')
  const property = {
    parcel_identifier: id,
    property_type: vacant
      ? 'VacantLand'
      : description['Land Use'] === '110 : SINGLE FAMILY RESIDENCE(S)'
        ? 'SingleFamily'
        : 'LandParcel',
    property_legal_description_text:
      [1, 2, 3]
        .map((n) => legal['Legal Desc ' + n])
        .filter(Boolean)
        .join(' ') || null,
    subdivision: legal['Subdivision Name'] || null,
    zoning: description.Zoning || null,
  }
  if (vacant) property.build_status = 'VacantLand'
  if (legal['Unit Desc'] === 'DWELLING') property.build_status = 'Improved'
  const usage = description.Class?.split(' : ')[1]
  if (['RESIDENTIAL', 'COMMERCIAL', 'INDUSTRIAL', 'AGRICULTURAL'].includes(usage))
    property.property_usage_type = usage[0] + usage.slice(1).toLowerCase()
  if (/^[1-9]\d*$/.test(description['Living Units']))
    property.number_of_units = +description['Living Units']
  const propertySources = ['profileall', 'fulllegal']
  if (
    records.dweldat_main?.length === 1 &&
    records.dweldat_main[0].$('table[id="Characteristics"]').length
  ) {
    if (vacant) throw Error('Conflicting occupancy and dwelling')
    const built = fields(records.dweldat_main[0].$, 'Characteristics')['Year Built']
    if (/^\d{4}$/.test(built) && +built >= 1700 && built <= year) {
      property.property_structure_built_year = +built
      propertySources.push('dweldatmain')
    }
  }
  await entity('property', 'property', property, ...propertySources)
  await entity('normalized_address', 'normalized_address', roll.address, 'profileall', 'fulllegal')
  await link('property_has_address', 'property', 'normalized_address')
  if (legal['Subd Block'] || legal['Subd Lot']) {
    await entity(
      'location',
      'location',
      {
        block: legal['Subd Block'] || null,
        lot: legal['Subd Lot'] || null,
        range: null,
        section: null,
        township: null,
      },
      'fulllegal',
    )
    await link('property_has_location', 'property', 'location')
  }
  for (const c of captures) await link('property_has_file', 'property', 'file_' + c.name)
  const values = grid(
    records.value_history[0].$,
    'Real Estate Value History',
    'Tax Year|Cost/Ovr|Appr Land|Appr Bldg|Appraised Total|Deferred Land|Historic|Exempt|SR Exclusion|Vet Exclusion|Taxable Total',
  )
  const seenYears = new Set(),
    current = fields(profile, 'Valuation')
  for (const row of values) {
    const [yr, , land, building, total, deferred, historic, exempt, senior, veteran, taxable] = row
    if (!/^(19|20)\d\d$/.test(yr) || yr > year || seenYears.has(yr))
      throw invalidSourceRecord;
    seenYears.add(yr)
    const key = 'tax_' + yr,
      tax = {
        tax_year: +yr,
        property_land_amount: amount(land),
        property_building_amount: building ? amount(building) : null,
        property_market_value_amount: amount(total),
        property_taxable_value_amount: amount(taxable),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      }
    if (
      tax.property_land_amount + (tax.property_building_amount ?? 0) !== amount(total) ||
      amount(taxable) > amount(total)
    )
      throw invalidSourceRecord;
    if (exempt) tax.property_exemption_amount = amount(exempt)
    const sources = ['valuehistory']
    if (yr === year) {
      for (const [field, v] of [
        ['Appraised Land', land],
        ['Appraised Building', building],
        ['Appraised Total', total],
        ['Total Assessed', taxable],
        ['Deferred', deferred],
      ]) {
        if (amount(current[field]) !== amount(v)) throw invalidSourceRecord;
      }
      tax.property_assessed_value_amount = amount(current['Total Assessed'])
      sources.push('profileall')
      if (current['Exempts/Excluded'] === '0') tax.property_exemption_amount = 0
      // The pricing ladder includes additions. Do not substitute the base cost or the adjusted roll value.
      const dwelling = records.dweldat_main
      if (dwelling.length === 1 && dwelling[0].$('table[id="Pricing Ladder"]').length) {
        const ladder = fields(dwelling[0].$, 'Pricing Ladder')
        if (ladder['Total RCN W/ Additions'])
          tax.building_replacement_cost_amount = amount(ladder['Total RCN W/ Additions'])
        if (ladder['Total RCNLD']) tax.building_depreciated_value_amount = amount(ladder['Total RCNLD'])
        sources.push('dweldatmain')
      }
    } else if (
      amount(taxable) === amount(total) &&
      ![deferred, historic, exempt, senior, veteran].some((x) => x && amount(x))
    )
      tax.property_assessed_value_amount = amount(total)
    await entity('tax', key, tax, ...sources)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file_valuehistory')
  }
  if (!seenYears.has(year)) throw invalidSourceRecord;
  const district = fields(profile, 'Parcel')['Tax Jurisdiction']?.split(' : ')[1]
  const category = district?.endsWith(' FIRE DISTRICT')
    ? 'Fire District'
    : /^(CITY|TOWN) OF /.test(district)
      ? 'Municipal'
      : null
  if (category) {
    await entity(
      'tax_authority',
      'tax_authority',
      { authority_name: district, authority_category: category, authority_account_identifier: null },
      'profileall',
    )
    await link('property_has_tax_authority', 'property', 'tax_authority')
    await link('tax_has_authority', 'tax_' + year, 'tax_authority')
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
  const other = new Set(["landmain","sales","sales#"])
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
