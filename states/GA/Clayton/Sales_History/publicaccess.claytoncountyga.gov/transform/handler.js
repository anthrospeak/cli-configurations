import { load } from 'cheerio'
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (s) => tidy(s).toUpperCase()
function street(line) {
  const tokens = upper(line).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  if (
    !/^\d+[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    /\b(APT|STE|UNIT|SUITE)\b|#/.test(upper(line))
  )
    throw Error('Expected an unambiguous street without a unit')
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffixes = {
    STREET: 'ST',
    ROAD: 'RD',
    PLACE: 'PL',
    DRIVE: 'DR',
    TRACE: 'TRCE',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    COURT: 'CT',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  const last = tokens[tokens.length - 1]
  const suffix = suffixes[last] || last
  const hasSuffix =
    tokens.length > 1 &&
    /^(ST|RD|PL|DR|TRCE|CIR|AVE|CT|LN|BLVD|TRL|PKWY|HWY|TER|WAY|PT|CV|XING|PASS|RDG|PLZ|WALK|PATH|RUN|SQ|BND|GLN|LOOP|VW|HL|CRK|GRV|MNR|MDW|VLY|PARK|HTS|LNDG|SPGS|LK)$/.test(
      suffix,
    )
  if (hasSuffix) tokens.pop()
  const pre = tokens.length > 1 && dir(tokens[0]) ? tokens.shift() : null
  if (!tokens.length || tokens.some(dir)) throw Error('Ambiguous street direction')
  return {
    street_number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: hasSuffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
  }
}

function date(s) {
  const v = tidy(s)
  if (!v) return null
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
  const raw = numeric
    ? numeric[3] + '-' + numeric[1].padStart(2, '0') + '-' + numeric[2].padStart(2, '0')
    : v
  if (!/^\d{4}-\d\d-\d\d$/.test(raw) || new Date(raw).toISOString().slice(0, 10) !== raw)
    throw Error('Invalid date')
  return raw
}

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = (n) => captures.find((c) => c.name === n).request
  const data = JSON.parse(await readCapture('gis'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.parcelid
  if (
    !id ||
    data.features.length !== 1 ||
    data.exceededTransferLimit ||
    req('gis').multiValueQueryString.where[0] !== "parcelid='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    upper(row.siteaddres) !== upper(row.streetno + ' ' + row.streetname) ||
    !row.sitecity ||
    !/^\d{5}$/.test(row.sitezip5)
  )
    throw Error('Conflicting or incomplete Clayton parcel')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc) await link('source_http_request_has_source_document', source(name), doc)
  }
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  const address = {
    ...street(row.siteaddres),
    city_name: upper(row.sitecity),
    postal_code: row.sitezip5,
    plus_four_postal_code: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Clayton',
    route_number: null,
    unit_identifier: null,
  }
  await emit('normalized_address', 'normalized_address', address, 'gis')
  return { emit, link, row, feature, id, req, address, captures }
}

function number(value) {
  const text = tidy(value).replace(/[$,]/g, '')
  if (!text) return null
  if (!/^-?\d*(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)))
    throw Error('Invalid county number')
  return Number(text)
}
async function cards(ctx) {
  const c = await context(ctx)
  const { id, req, row, emit, link } = c
  const tables = {}
  let year
  for (const { name: key } of c.captures) {
    const name = key.replace(/-/g, '_')
    if (name === 'gis') continue
    const q = req(key).multiValueQueryString
    const $ = load(await ctx.readCapture(key))
    if (
      q.mode[0] !== name ||
      q.pin[0] !== id ||
      $('#hdXPin').attr('value') !== id ||
      tidy($('h1 td.DataletHeaderTop').first().text()) !== 'PARID: ' + id ||
      upper($('h1 td.DataletHeaderBottom').last().text()) !== upper(row.siteaddres) ||
      upper($('input[name="hdMode"]').attr('value')) !== upper(name)
    )
      throw Error('Wrong parcel, street or card mode for ' + name)
    const cardYear = number($('#hdXTaxYr').attr('value'))
    if (!cardYear || (year && year !== cardYear)) throw Error('Mismatched tax years')
    year = cardYear
    if (!$('div[id^="datalet_div"]').length && !/-- No Data --/.test($('.holder').text()))
      throw Error('Missing parcel tables')
    $('div[id^="datalet_div"]').each((_, div) => {
      const key = $(div).attr('name')
      const rows = []
      $(div)
        .find('table[id] tr')
        .each((_, tr) => {
          const cells = $(tr)
            .children('td')
            .toArray()
            .map((td) => tidy($(td).text()))
          if (cells.some(Boolean)) rows.push(cells)
        })
      if (tables[key]) throw Error('Ambiguous data section ' + key)
      tables[key] = rows
    })
  }
  const fields = (k) => Object.fromEntries(tables[k] || [])
  const rows = (k) => (tables[k] || []).slice(1).filter((a) => !/^Total:?$/i.test(a[0]))
  async function property(extra = {}, ...sources) {
    const single = upper(row.landused) === 'RESIDENTIAL 1 FAMILY'
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: single ? 'SingleFamily' : 'LandParcel',
        ...(single ? { property_usage_type: 'Residential', number_of_units: 1 } : {}),
        property_legal_description_text: tidy(row.lot) || null,
        subdivision: tidy(row.subdname) || null,
        ...extra,
      },
      'gis',
      ...sources,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const point = c.feature.centroid
    if (
      !Number.isFinite(point?.x) ||
      !Number.isFinite(point?.y) ||
      point.x < -85 ||
      point.x > -83 ||
      point.y < 33 ||
      point.y > 34
    )
      throw Error('Invalid geographic centroid')
    await emit(
      'location',
      'location',
      {
        longitude: point.x,
        latitude: point.y,
        township: null,
        range: null,
        section: null,
        block: null,
        lot: /^LOT (\d+[A-Z]?)$/.exec(upper(row.lot))?.[1] || null,
      },
      'gis',
    )
    await link('property_has_location', 'property', 'location')
  }
  async function file(mode, label) {
    await emit(
      'file',
      'file',
      {
        name: 'Clayton County ' + label + ' ' + id,
        original_url:
          req(mode.replace(/_/g, '-')).url +
          '?mode=' +
          mode +
          '&UseSearch=no&pin=' +
          encodeURIComponent(id),
      },
      mode,
    )
    await link('property_has_file', 'property', 'file')
  }
  return { ...c, fields, rows, year, property, file }
}

// The residence card and the earlier GIS snapshot each report one transfer.
// Coalesce identical sales. Never mix the older deed citation into a newer sale.
async function transfers({ row, fields, emit, link }) {
  const current = fields('APPEAL_SALE_INFO')
  const records = new Map()
  function add(day, price, source) {
    if (!day) return
    const entry = records.get(day) || { sale: { ownership_transfer_date: day }, sources: [] }
    if (price > 0) {
      if (entry.sale.purchase_price_amount && price !== entry.sale.purchase_price_amount)
        throw Error('Conflicting consideration')
      entry.sale.purchase_price_amount = price
    }
    entry.sources.push(source)
    records.set(day, entry)
  }
  add(date(current['Latest Sale Date']), number(current['Sale Price']), 'residential')
  if (row.saledate)
    add(
      date(String(row.saledate).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')),
      number(row.saleprice),
      'gis',
    )
  if (!records.size) throw Error('No dated transfer')
  for (const [i, day] of [...records.keys()].sort().reverse().entries()) {
    const { sale, sources } = records.get(day)
    const name = 'sales_history_' + i
    await emit('sales_history', name, sale, ...sources)
    if (i === 0) await link('property_has_sales_history', 'property', name)
    if (sources.includes('residential')) await link('sales_history_has_file', name, 'file')
  }
}
export async function handler(ctx) {
  const c = await cards(ctx)
  await c.property()
  await c.file('residential', 'assessor sale information')
  await transfers(c)
}
