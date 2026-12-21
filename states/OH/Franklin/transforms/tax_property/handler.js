import { load } from 'cheerio'
const url =
  'https://property.franklincountyauditor.com/_web/datalets/datalet.aspx'
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function identify($, mode, card) {
  const pin = $('#hdXPin').val(),
    year = $('#hdTaxYear').val()
  const site = $('h1 .DataletHeaderBottomRight'),
    street = tidy(site.text()).toUpperCase()
  const text = tidy($('h1 .DataletHeaderTopLeft').text())
  const id = /^Parcel ID: (\d{3}-\d{6})-00$/.exec(text)?.[1]
  if (
    !id ||
    pin !== id.replace('-', '') + '00' ||
    $('#hdPin').val() !== pin ||
    $('#hdJur').val() !== '025' ||
    $('#hdMode').val() !== mode.toUpperCase() ||
    $('#hdCard').val() !== String(card) ||
    !/^20\d\d$/.test(year)
  )
    throw invalidSourceRecord;
  if (
    site.length !== 1 ||
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(street) ||
    /\b(UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|N\/A|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED)\b|[&,/]/.test(
      street,
    )
  )
    throw invalidSourceRecord;
  if (mode === 'profileall') {
    const row = $('#Owner tr').filter(
      (_, tr) =>
        tidy($(tr).children().first().text()) === 'Site (Property) Address',
    )
    if (
      row.length !== 1 ||
      tidy(row.children().eq(1).text()).toUpperCase() !== street
    )
      throw invalidSourceRecord;
  }
  return { pin, year, street, id }
}

function address(line, zip) {
  const text = tidy(line).toUpperCase().replace(/\./g, '')
  const parts =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+?)(?: (?:APT|UNIT|SUITE|STE|#) *([A-Z0-9-]+))?$/.exec(
      text,
    )
  if (
    !parts ||
    !/^[0-9]{5}(?:-\d{4})?$/.test(zip) ||
    /^0{5}/.test(zip) ||
    !/^[A-Z0-9]/.test(parts[2]) ||
    !/([A-Z])/.test(parts[2]) ||
    /\b(?:UNKNOWN|NONE|NULL|UNNAMED|NO ADDRESS|TBD|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE|UNDETERMINED|NA)\b/.test(
      text,
    ) ||
    /\b(?:APT|UNIT|SUITE|STE|AND|OR)\b|\b\d+\b/.test(parts[2])
  )
    throw invalidSourceRecord;
  const words = parts[2].split(' ')
  const dir = (s) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(words[words.length - 1]) ? words.pop() : null
  const last = words[words.length - 1]
  const suffix =
    {
      BL: 'BLVD',
      AV: 'AVE',
      BOULEVARD: 'BLVD',
      AVENUE: 'AVE',
      DRIVE: 'DR',
      ROAD: 'RD',
      STREET: 'ST',
      LANE: 'LN',
      COURT: 'CT',
      PLACE: 'PL',
      CIRCLE: 'CIR',
      PARKWAY: 'PKWY',
      TERRACE: 'TER',
      TRAIL: 'TRL',
    }[last] || last
  const hasSuffix =
    words.length > 1 &&
    /^(ST|RD|DR|LN|AVE|BLVD|CT|PL|CIR|PKWY|TER|TRL|WAY|LOOP|RDG|XING|SQ|RUN|BND|PLZ|HWY|GRV|HL|VW|PT|GLN|PASS|PATH|WALK|PIKE|CV|PARK|HTS|LK|MNR|CRK|LNDG|ROW|ALY)$/.test(
      suffix,
    )
  if (hasSuffix) words.pop()
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  if (!words.length || words.some(dir) || !/[A-Z]/.test(words.join('')))
    throw Error('Unclear street name')
  return {
    street_number: parts[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: hasSuffix
      ? suffix[0] + suffix.slice(1).toLowerCase()
      : null,
    unit_identifier: parts[3] || null,
    route_number: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.split('-')[1] || null,
    city_name: null,
    state_code: 'OH',
    country_code: 'US',
    county_name: 'Franklin',
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const s of sources)
      await link(type + '_has_source_http_request', name, source(s))
  }
  const captures = input.captures.captures
  if (new Set(captures.map((c) => c.name)).size !== captures.length)
    throw invalidSourceRecord;
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc)
      await link('source_http_request_has_source_document', source(name), doc)
  }

  const pages = {}
  let profile
  for (const { name, request } of captures) {
    const mode = name.replace(/-\d+$/, '').replace('-', '_')
    const q = request.multiValueQueryString
    const card = Number(name.match(/-(\d+)$/)?.[1] || 1)
    const $ = load(await readCapture(name))
    const page = identify($, mode, card)
    profile = profile || page
    if (
      request.method !== 'GET' ||
      request.url !== url ||
      q.mode.join() !== mode ||
      q.pin.join() !== page.pin ||
      q.UseSearch.join() !== 'no' ||
      (card > 1 &&
        (q.card.join() !== String(card) || q.taxyr.join() !== page.year)) ||
      profile.pin !== page.pin ||
      profile.street !== page.street ||
      profile.year !== page.year
    )
      throw invalidSourceRecord;
    const tables = {}
    $('table[id]').each((_, el) => {
      const key = $(el).attr('id')
      if (!key || key === 'Table1') return
      const rows = $(el)
        .find('tr')
        .toArray()
        .map((tr) =>
          $(tr)
            .children('td,th')
            .toArray()
            .map((td) => tidy($(td).text())),
        )
        .filter((row) => row.some(Boolean))
      if (tables[key]) throw Error('Duplicate table ' + key)
      tables[key] = rows
    })
    pages[name] = tables
  }
  const { id, street, year } = profile
  const p = pages.profileall
  function pairs(rows) {
    const named = rows.filter((r) => r[0])
    if (new Set(named.map((r) => r[0])).size !== named.length)
      throw Error('Duplicate Auditor field')
    return Object.fromEntries(named)
  }
  function number(s) {
    if (s == null || s === '') return null
    if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+|\d*\.\d+)$/.test(s))
      throw Error('Invalid numeric value ' + s)
    return Number(s.replace(/[$,]/g, ''))
  }
  const status = pairs(p[year + ' Tax Status'])
  if (!status['Tax District']?.startsWith(id.slice(0, 3) + ' - '))
    throw invalidSourceRecord;
  const site = address(street, status['Zip Code'])
  const muni = status['City/Village']
  if (muni && /^[A-Z][A-Z .'-]+ (CITY|VILLAGE)$/.test(muni))
    site.municipality_name = muni.replace(/ (CITY|VILLAGE)$/, '')
  const start = p.Owner.findIndex((r) => r[0] === 'Legal Description')
  const end = p.Owner.findIndex((r) => r[0] === 'Legal Acres')
  if (
    start < 0 ||
    end <= start ||
    p.Owner.slice(start + 1, end).some((r) => r[0])
  )
    throw Error('Unclear legal description')
  const legal = tidy(
    p.Owner.slice(start, end)
      .map((r) => r[1])
      .join(' '),
  )
  const use = status['Land Use']
  if (
    !/^\d+ - ONE-FAM DWLG\b/.test(use) ||
    status['Property Class'] !== 'R - Residential'
  )
    throw Error('Expected a single family residence')
  const dwelling = p['Dwelling Data']
  if (
    dwelling?.length !== 2 ||
    dwelling[0].join('|') !==
      'Yr Built|Tot Fin Area|Rooms|Bedrooms|Full Baths|Half Baths' ||
    dwelling[1].length !== 6
  )
    throw invalidSourceRecord;
  const [built, area, rooms, beds, full, half] = dwelling[1].map(number)
  if (!(built > 0 && built <= Number(year) && area > 0))
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    build_status: 'Improved',
    property_structure_built_year: built,
    livable_floor_area: String(area),
  }

  await emit('property', 'property', property, 'profileall')
  await emit('normalized_address', 'normalized_address', site, 'profileall')
  await link('property_has_address', 'property', 'normalized_address')

  const location = { township: null, range: null, section: null, block: null }
  const lotId = /\bLOT ([A-Z0-9]+)(?: BLK ([A-Z0-9-]+))?$/.exec(legal)
  if (lotId && !/\b(?:PT|PART|LOTS|AND)\b|&/.test(legal)) {
    location.lot = lotId[1]
    location.block = lotId[2] || null
  }
  await emit('location', 'location', location, 'profileall')
  await link('property_has_location', 'property', 'location')
  async function fileFor(key, title) {
    const request = captures.find((c) => c.name === key).request
    const query = Object.entries(request.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
      .join('&')
    const file = 'file_' + key.replace(/-/g, '_')
    await emit(
      'file',
      file,
      {
        name: 'Franklin County Auditor ' + id + ' ' + title,
        original_url: url + '?' + query,
      },
      key,
    )
    await link('property_has_file', 'property', file)
    return file
  }

  {
    const summary = pages.histvalue['Value History']
    if (
      summary[0].join('|') !== 'Year|Auditor’s Appraised Value|Taxable Value' ||
      summary.length < 2 ||
      Object.keys(pages).filter((k) => k.startsWith('histvalue')).length !==
        summary.length - 1
    )
      throw invalidSourceRecord;
    const district = status['School District'].replace(
      / \[SD Income Tax\]$/,
      '',
    )
    if (!/^\d+ - .+/.test(district)) throw Error('Unclear school district')
    await emit(
      'tax_authority',
      'tax_authority',
      {
        authority_name: district.split(' - ')[1],
        authority_account_identifier: district.split(' - ')[0],
        authority_category: 'School District',
      },
      'profileall',
    )
    await link('property_has_tax_authority', 'property', 'tax_authority')
    for (const [index, row] of summary.entries()) {
      const key =
        index === 0
          ? 'profileall'
          : index === 1
            ? 'histvalue'
            : 'histvalue-' + index
      const card = pages[key]
      const y = index === 0 ? year : row[0]
      if (
        !/^\d{4}$/.test(y) ||
        (index &&
          (y >= (index === 1 ? year : summary[index - 1][0]) ||
            card['Value History Details'][0].join() !== 'TAX YEAR,' + y ||
            JSON.stringify(card['Value History']) !== JSON.stringify(summary)))
      )
        throw invalidSourceRecord;
      // The profile table ID ends at the unescaped apostrophe in Auditor's.
      const app = card[index ? 'Auditor’s Appraised Value' : year + ' Auditor']
      const tax = card[index ? 'Taxable Value' : year + ' Taxable Value']
      function values(table, label) {
        if (table[0].join('|') !== '|Land|Improvements|Total')
          throw Error('Unexpected valuation columns')
        const found = table.filter((r) => r[0] === label)
        if (found.length !== 1 || found[0].length !== 4)
          throw Error('Incomplete valuation')
        const nums = found[0].slice(1).map(number)
        if (nums.includes(null) || nums[0] + nums[1] !== nums[2])
          throw Error('Valuation totals conflict')
        return nums
      }
      const [land, building, market] = values(app, 'Total')
      const taxable = values(tax, 'Total')[2]
      const exempt = values(tax, 'Exempt')[2]
      for (const table of [app, tax]) {
        const rows = ['Base', 'TIF', 'Exempt'].map((k) => values(table, k))
        if (
          values(table, 'Total').some(
            (v, i) => v !== rows.reduce((total, row) => total + row[i], 0),
          )
        )
          throw invalidSourceRecord;
      }
      if (exempt || values(tax, 'TIF')[2])
        throw invalidSourceRecord;
      if (index && (number(row[1]) !== market || number(row[2]) !== taxable))
        throw invalidSourceRecord;
      const facts = {
        tax_year: Number(y),
        property_market_value_amount: market,
        property_land_amount: land,
        property_building_amount: building,
        property_taxable_value_amount: taxable,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      }
      if (exempt === 0) facts.property_exemption_amount = 0
      const cauv = app.find((r) => r[0] === 'Cauv')
      if (cauv && number(cauv[1]) != null)
        facts.agricultural_valuation_amount = number(cauv[1])
      const name = 'tax_' + y
      await emit('tax', name, facts, key, ...(index > 1 ? ['histvalue'] : []))
      await link('property_has_tax', 'property', name)
      await link('tax_has_file', name, await fileFor(key, 'Value ' + y))
      if (!index) {
        await link('tax_has_authority', name, 'tax_authority')
      }
    }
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
  const other = new Set(["residential","sales-summary"])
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
