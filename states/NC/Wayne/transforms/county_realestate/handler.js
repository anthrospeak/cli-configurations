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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1)
  }
  function tree(lengths) {
    const codes = []
    let code = 0
    for (let len = 1; len <= 15; len++) {
      const table = []
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i
      })
      codes[len] = table
      code *= 2
    }
    return () => {
      let n = 0
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1)
        if (codes[i][n] !== undefined) return codes[i][n]
      }
      throw Error('Invalid PDF Huffman code')
    }
  }
  const out = []
  function append(c) {
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized statement page')
    out.push(c)
  }
  let final
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 3) throw Error('Reserved block type')
    if (!type) {
      pos = (pos + 7) & ~7
      let n = bits(16)
      if (bits(16) !== 65535 - n) throw Error('Stored block length')
      while (n--) append(bits(8))
      continue
    }
    let literal, distance
    if (type === 1) {
      literal = tree(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)))
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
        }
      }
      literal = tree(lengths.slice(0, nl))
      distance = tree(lengths.slice(nl))
    }
    for (;;) {
      const k = literal()
      if (k === 256) break
      if (k < 256) {
        append(k)
        continue
      }
      if (k > 285) throw Error('Invalid length')
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163,
          195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      for (let i = 0; i < size; i++) append(out[out.length - back])
    }
  } while (!final)
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a) throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// Wayne's ITSPublic report has a Flate-compressed, positioned text layer.
// Read the printed parcel header and value columns, never the mailing address.
function appraisal(bytes, r) {
  const pdf = binary(bytes)
  const contents = [...pdf.matchAll(/\/Contents\s+(\d+) 0 R/g)]
  check(
    pdf.startsWith('%PDF-1.7') &&
      pdf.trimEnd().endsWith('%%EOF') &&
      contents.length > 0 &&
      contents.length === (pdf.match(/\/Type \/Page\b/g) || []).length,
    'Incomplete appraisal cards',
  )
  const { value, prop } = r
  const cards = contents.map((content, i) => readCard(content, i + 1))
  const sum = (key) => cards.reduce((v, c) => v + c[key], 0)
  check(
    sum('market') === value.property_market_value_amount &&
      sum('building') === value.property_building_amount &&
      sum('land') === value.property_land_amount &&
      cards.every((c) => c.taxable === cards[0].taxable),
    'Mismatched card values',
  )
  value.property_taxable_value_amount = cards[0].taxable
  const built = cards.filter((c) => c.building > 0)
  if (built.length) {
    prop.build_status = 'Improved'
    value.building_depreciated_value_amount = value.property_building_amount
    if (built.every((c) => c.cost > 0)) value.building_replacement_cost_amount = sum('cost')
    if (built.every((c) => c.residential)) {
      prop.property_usage_type = 'Residential'
      if (built.length === 1)
        prop.property_type = built[0].texts.includes('TYPE: MOBILE HOME') ? 'MobileHome' : 'SingleFamily'
      if (built.every((c) => c.heated > 0)) prop.livable_floor_area = String(sum('heated'))
      if (built.every((c) => c.total > 0)) prop.total_area = String(sum('total'))
    }
    if (built.length === 1) Object.assign(prop, built[0].years)
  }
  return { texts: cards.flatMap((c) => c.texts), cells: cards[0].cells, built }
  function readCard(content, index) {
    const header = new RegExp(
      '(?:^|\\n)' + content[1] + ' 0 obj\\s+<<\\/Length \\d+ 0 R\\s+/Filter /FlateDecode >>\\s+stream\\r?\\n',
    ).exec(pdf)
    check(header, 'Unsupported appraisal format')
    const start = header.index + header[0].length
    const end = pdf.indexOf('\r\nendstream', start)
    check(end > start, 'Truncated property card')
    const stream = inflate(bytes.slice(start, end))
    const cells = [...stream.matchAll(/ TL ([\d.]+) ([\d.]+) Td \((.*)\) Tj/g)]
      .map(([, x, y, t]) => ({ x: +x, y: +y, t: clean(t.replace(/\\([()\\])/g, '$1')) }))
      .filter((c) => c.t)
    const texts = cells.map((c) => c.t)
    const one = (test, label) => {
      const found = cells.filter(test)
      check(found.length === 1, 'Missing or repeated card ' + label)
      return found[0]
    }
    const on = (label, min, max, offset = 0) => {
      const a = one((c) => c.t === label, label)
      return one((c) => c.x >= min && c.x < max && Math.abs(c.y - a.y + offset) < 0.2, label + ' value').t
    }
    const pin = one((c) => c.t.startsWith('PARCEL ID:'), 'PIN')
    const street = one((c) => c.x < 400 && Math.abs(c.y - pin.y + 7.776) < 0.2, 'situs')
    check(
      pin.t === 'PARCEL ID: ' + r.id &&
        street.t === r.info.ADDRESS &&
        texts.includes('CARD NO. ' + index + ' OF ' + contents.length) &&
        texts.some((x) => x.endsWith('TAX YEAR: ' + r.year)) &&
        texts.some((x) => x.startsWith(r.id + ' (' + r.prid + ') GROUP:')),
      'Conflicting card identity or situs',
    )
    const card = {
      cells,
      texts,
      years: {},
      cost: 0,
      heated: 0,
      total: 0,
      taxable: num(on('TOTAL TAXABLE VALUE - PARCEL $', 700, 790)),
      market: num(on('TOTAL MARKET VALUE - CARD', 700, 790)),
      land: num(on('MARKET LAND VALUE - CARD', 700, 790)),
      building: num(on('DEPR. BUILDING VALUE - CARD', 700, 790)),
    }
    check(
      num(on('TOTAL VALUE DEFERRED - PARCEL', 700, 790)) === num(r.info.DEFERRED),
      'Inconsistent deferral',
    )
    if (card.building > 0) {
      card.residential = texts.some((t) => /^TYPE: ((RURAL )?SINGLE FAMILY RESIDENTIAL|MOBILE HOME)$/.test(t))
      const heated = texts.find((x) => /^HEATED AREA [0-9,]+$/.test(x))
      if (heated) card.heated = num(heated.slice(12))
      const total = texts.join(' ').match(/TOTALAREA:(\d+)\b/)
      if (total) card.total = +total[1]
      for (const [label, field] of [
        ['AYB', 'property_structure_built_year'],
        ['EYB', 'property_effective_built_year'],
        ['RCN', 'cost'],
      ]) {
        const tag = one((c) => c.t === label && c.y > 490, label)
        const v = cells.find((c) => Math.abs(c.x - tag.x) < 9 && Math.abs(c.y - tag.y + 7.272) < 0.2)?.t
        if (!v) continue
        if (field === 'cost') card.cost = num(v)
        else if (/^\d{4}$/.test(v) && +v >= 1600 && +v <= +r.year) card.years[field] = +v
      }
    }
    return card
  }
}
function lot(acres, area) {
  return {
    lot_length_feet: null,
    lot_width_feet: null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
    lot_size_acre: acres > 0 ? acres : null,
    lot_area_sqft: area > 0 ? Math.round(area) : null,
    lot_type:
      acres > 0 ? (acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre') : null,
  }
}

function structure(fields) {
  return {
    architectural_style_type: null,
    attachment_type: null,
    exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null,
    exterior_wall_condition: null,
    exterior_wall_insulation_type: null,
    flooring_material_primary: null,
    flooring_material_secondary: null,
    subfloor_material: null,
    flooring_condition: null,
    interior_wall_structure_material: null,
    interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null,
    interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null,
    interior_wall_condition: null,
    roof_covering_material: null,
    roof_underlayment_type: null,
    roof_structure_material: null,
    roof_design_type: null,
    roof_condition: null,
    roof_age_years: null,
    gutters_material: null,
    gutters_condition: null,
    roof_material_type: null,
    foundation_type: null,
    foundation_material: null,
    foundation_waterproofing: null,
    foundation_condition: null,
    ceiling_structure_material: null,
    ceiling_surface_material: null,
    ceiling_insulation_type: null,
    ceiling_height_average: null,
    ceiling_condition: null,
    exterior_door_material: null,
    interior_door_material: null,
    window_frame_material: null,
    window_glazing_type: null,
    window_operation_type: null,
    window_screen_material: null,
    primary_framing_material: null,
    secondary_framing_material: null,
    structural_damage_indicators: null,
    ...fields,
  }
}

function utility(fields) {
  return {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
    ...fields,
  }
}

function ownerParty(raw) {
  const name = clean(raw)
    .replace(/ (WIFE|HUSBAND|SPOUSE)$/, '')
    .replace(/,$/, '')
  if (!name || /;|\b(?:TRUST|TRUSTEE|HEIRS|ETAL|ESTATE|ET ALS?|UNKNOWN|UNASSIGNED|ETUX|AND)\b/.test(name))
    return
  if (
    /\b(?:LLC|INC|CORP|COMPANY|LTD|LLP|LP|ASSOCIATION)$/.test(name) &&
    !/, /.test(name.replace(/, (LLC|INC)$/, ' $1'))
  )
    return ['company', { name, sunbiz_document_number: null }]
  const p = /^([A-Z'-]+),? ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
  if (
    !p ||
    /\b(?:JR|SR|III?|IV|LLC|STATE|COUNTY|CITY|TRUSTEES|HOLDINGS|DEVELOPMENT|PROPERTIES|FAMILY|BANK|INVESTMENTS|PARTNERS|CHURCH|OF|GROUP|FARMS|HOMES|REALTY|FOUNDATION|NORTH|SOUTH)\b/.test(
      name,
    )
  )
    return
  const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()) || null
  return [
    'person',
    {
      last_name: title(p[1]),
      first_name: title(p[2]),
      middle_name: title(p[3]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function parties(put, link) {
  const cache = new Map()
  return async function add(names, sale) {
    for (const raw of new Set(names.map(clean))) {
      const party = ownerParty(raw)
      if (!party) continue
      const [type, entity] = party
      const key = JSON.stringify(entity)
      if (!cache.has(key)) cache.set(key, await put(type, entity, 'result', type + '_' + (cache.size + 1)))
      if (sale) await link('sales_history_has_' + type, sale, cache.get(key))
      else await link(type + '_has_property', cache.get(key), 'property')
    }
  }
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

import { load } from 'cheerio'
async function mapPreparedRecord(helpers) {
  const { caps, link, put, cite, verify, finish } = context(helpers)
  const id = caps.find((c) => c.name === 'search')?.request?.json?.ParcelNumber
  check(typeof id === 'string', 'Invalid selector type')
  verify(id)
  const read = new Set()
  const r = await gather(
    id,
    async (name, path, json) => {
      const req = caps.find((c) => c.name === name)?.request
      check(
        !read.has(name) &&
          req?.method === 'POST' &&
          req.url === (base + path).replace(/\/$/, '') &&
          Object.keys(req.multiValueQueryString || {}).length === 0 &&
          Object.keys(req.json || {}).length === Object.keys(json).length &&
          Object.entries(json).every(([k, v]) => req.json[k] === v),
        'Mismatched source ' + name,
      )
      read.add(name)
      return helpers.readCapture(name)
    },
    load,
  )

  const card = caps.find((c) => c.name === 'card')?.request
  check(
    card?.method === 'GET' &&
      card.url === base + 'AppraisalCard.aspx' &&
      JSON.stringify(card.multiValueQueryString) === JSON.stringify({ prid: [r.prid] }) &&
      read.size + 1 === caps.length,
    'Wrong appraisal card request',
  )
  const { texts, cells, built } = appraisal(helpers.readCaptureBytes('card'), r)
  const { prop, info, address, transfer } = r
  await put('property', prop)
  for (const source of ['search', 'result', 'card']) await cite('property', 'property', source)
  await put('normalized_address', address)
  for (const source of ['result', 'card']) await cite('normalized_address', 'normalized_address', source)
  await link('property_has_address', 'property', 'normalized_address')
  await put('file', {
    name: 'Wayne County appraisal card ' + id,
    original_url: base + 'AppraisalCard.aspx?prid=' + r.prid,
  })
  await link('property_has_file', 'property', 'file')
  await put('location', {
    lot: /^LT ([A-Z0-9-]+)\b/.exec(prop.property_legal_description_text)?.[1] || null,
    block: null,
    range: null,
    section: null,
    township: r.township,
  })
  await link('property_has_location', 'property', 'location')

  await put('tax', r.value)
  await cite('tax', 'tax', 'card')
  await cite('tax', 'tax', 'result')
  await link('property_has_tax', 'property', 'tax')
  // SalesData gives only month and year. The separately printed Deed Date
  // applies only to the matching book/page. No interpolated transaction days.

  await cite('property', 'property', 'sales')
  if (transfer) {
    const { book, page, day } = transfer
    const sale = { ownership_transfer_date: day },
      deed = { book, page }
    const row = r.sales.find(({ cell: c }) => c[1] === book && c[2] === page)?.cell
    const line = cells.find((c) => c.x > 565 && c.x < 595 && c.t === book && c.y > 295 && c.y < 355)
    if (row && line && transfer.unique) {
      const cardRow = cells
        .filter((c) => c.x > 565 && c.y === line.y)
        .sort((a, b) => a.x - b.x)
        .map((c) => c.t)
      check(
        cardRow[1] === page && cardRow[2] === row[3] && cardRow[3] === row[4] && cardRow.at(-1) === row[8],
        'Contradictory deed table',
      )
      if (cardRow[4] === 'WD') deed.deed_type = 'Warranty Deed'
      // A disqualified entry, vacant tract or bulk-sale note is insufficient
      // evidence for a price allocation, even when stamps are positive.
      if (
        row[6] === 'Qualified' &&
        row[7] === 'Improved' &&
        cardRow[5] === 'Q' &&
        cardRow[6] === 'I' &&
        num(row[8]) > 0 &&
        !texts.some((t) =>
          /\b(?:MULTI|MULTIPLE|LOTS|PARCELS|TRACTS|COMBINED|BULK|STAMPS|PORTION)\b/.test(t),
        ) &&
        !/[&+]/.test(prop.property_legal_description_text || '')
      )
        sale.purchase_price_amount = num(row[8])
    }
    await put('sales_history', sale)
    await cite('sales_history', 'sales_history', 'sales')
    await cite('sales_history', 'sales_history', 'card')
    await link('property_has_sales_history', 'property', 'sales_history')
    await put('deed', deed)
    await cite('deed', 'deed', 'card')
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await parties(put, link)(r.owners)
  const acres = /^([\d.]+) ACRES?$/.exec(info['LAND (UNITS/TYPE)'])
  if (acres && num(acres[1]) > 0) {
    await put('lot', lot(num(acres[1]), null))
    await link('property_has_lot', 'property', 'lot')
  }
  if (r.value.property_building_amount > 0) {
    function attribute(label) {
      const values = built.map(({ cells }) => {
        const i = cells.findIndex((c) => c.x < 100 && c.t === label)
        if (i >= 0) return cells.slice(i + 1).find((c) => c.x < 100)?.t
      })
      return values.every((v) => v === values[0]) ? values[0] : null
    }
    const material = { number_of_buildings: built.length }
    if (attribute('ROOFING COVER') === 'ASPHALT OR COMP SHINGLE') material.roof_material_type = 'Shingle'
    if (attribute('ROOFING STRUCTURE') === 'GABLE') material.roof_design_type = 'Gable'
    if (attribute('ROOFING STRUCTURE') === 'HIP') material.roof_design_type = 'Hip'
    if (attribute('SUB FLOOR SYSTEM') === 'PLYWOOD') material.subfloor_material = 'Plywood'
    if (attribute('INTERIOR WALL CONSTRUCTION') === 'DRYWALL/SHEETROCK')
      material.interior_wall_surface_material_primary = 'Drywall'
    if (attribute('INTERIOR FLOOR COVER') === 'CARPET') material.flooring_material_primary = 'Carpet'
    if (attribute('EXTERIOR WALLS') === 'FACE BRICK') material.exterior_wall_material_primary = 'Brick'
    const story =
      built.length === 1 &&
      texts.map((t) => /^STYLE: \d+ - (\d+(?:\.\d+)?) STOR(?:Y|IES)$/.exec(t)).find(Boolean)
    if (story) material.number_of_stories = +story[1]
    await put('structure', structure(material), 'card')
    await link('property_has_structure', 'property', 'structure')
    const systems = {}
    if (attribute('HEATING FUEL') === 'ELECTRIC') systems.heating_fuel_type = 'Electric'
    if (attribute('HEATING TYPE') === 'HEAT PUMP') systems.heating_system_type = 'HeatPump'
    if (attribute('AIR CONDITIONING TYPE') === 'CENTRAL') systems.cooling_system_type = 'CentralAir'
    if (Object.keys(systems).length) {
      await put('utility', utility(systems), 'card')
      await link('property_has_utility', 'property', 'utility')
    }
  }
  finish()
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
