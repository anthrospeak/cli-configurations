const base = 'https://taxsearch.co.davidson.nc.us/'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{5}[A-Z0-9]{8,11}$/.test(id)
function amount(value) {
  if (!/^(?:[0-9]+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(value)) throw Error('Missing or invalid amount')
  return Number(String(value).replace(/,/g, ''))
}
function fields(html, load) {
  const $ = load(html)
  const result = {}
  $('.info-row-label').each((_, el) => {
    const key = clean($(el).text()).replace(/ *:$/, '')
    if (Object.hasOwn(result, key)) throw Error('Duplicate field ' + key)
    result[key] = clean($(el).next('.info-row-text').text())
  })
  return result
}
function table(data) {
  if (
    !Array.isArray(data.rows) ||
    data.rows.length !== data.numRecords ||
    data.total > 1 ||
    data.rows.some((r) => !Array.isArray(r.cell))
  )
    throw invalidSourceRecord;
  return data.rows
}
const invalid =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|TBA|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNDEFINED|UNAVAILABLE|NOT AVAILABLE|MULTIPLE|AND|OR|PO BOX|P O BOX|PENDING|TEST)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row'.split(
    ' ',
  )
function address(raw) {
  const line = clean(raw)
  const [, street, zip, plus] = /^(.+?)(?: (\d{5})(?:-(\d{4}))?)?$/.exec(line) || []
  const unit = /^(.+?) (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/.exec(street)
  const parts = (unit?.[1] || street || '').split(' ')
  const number = parts.shift()
  const dir = /^(N|S|E|W|NE|SE|NW|SW)$/
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const end = parts.pop()
  const suffix = suffixes.find((s) => s.toUpperCase() === end)
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:STE|APT|UNIT|SUITE|LOT|BLDG)\b/.test(name) ||
    invalid.test(line) ||
    /^(?:0+|-+)$/.test(unit?.[2] || '') ||
    (zip && !/^2[78]\d{3}$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[2] || null,
    route_number: null,
    city_name: null,
    county_name: 'Davidson',
    state_code: 'NC',
    country_code: 'US',
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
  }
}
function checkStreet(raw, site) {
  if (!clean(raw)) return
  // Before construction, older records may show only the same unnumbered street.
  if (
    !site.unit_identifier &&
    clean(raw) ===
      [
        site.street_pre_directional_text,
        site.street_name,
        site.street_suffix_type.toUpperCase(),
        site.street_post_directional_text,
      ]
        .filter(Boolean)
        .join(' ')
  )
    return
  const other = address(raw)
  for (const k in other) {
    if ((k === 'postal_code' || k === 'plus_four_postal_code') && !other[k]) continue
    if (site[k] !== other[k]) throw invalidSourceRecord;
  }
}
async function parcel(id, read, load) {
  // Use the parcel/year in the exact-match result, without assuming the calendar year.
  const form = await read('search', 'RealEstateSearch/GetSearchTablePartial/', {
    PageSize: 50,
    ParcelNumber: id,
    ParcelSearch: 'false',
    ExactMatch: true,
  })
  if (!form.includes('PopulateTable("RealEstateSearch"')) throw Error('Missing Davidson search table')
  const rows = table(
    JSON.parse(
      await read('results', 'RealEstateSearch/GetSearchTableData', {
        Page: 1,
        NumRows: 25,
        Table: 'RealEstateSearch',
      }),
    ),
  )
  const row = rows[0],
    c = row?.cell
  if (
    rows.length !== 1 ||
    c.length !== 10 ||
    c[0] !== id ||
    !/^20\d\d$/.test(c[1]) ||
    row.id !== id + '/' + c[1] ||
    !/^\d+$/.test(c[2])
  )
    throw invalidSourceRecord;
  const year = c[1]
  const html = await read('record', 'RealEstateSearch/ViewParcel', { parcelNumber: id, taxYear: year })
  const f = fields(html, load)
  const key = /PopulateTable\("SalesData", '\{~id~:~(\d+)~/.exec(html)?.[1]
  if (
    !key ||
    !html.includes('AppraisalCard.aspx?prid=' + key + "'") ||
    f['PARCEL ID'] !== id ||
    !/^\d{4}-\d\d-\d\d-\d{4}[A-Z]?$/.test(c[9]) ||
    f['PIN#'] !== c[9] ||
    f['ACCOUNT NUMBER'] !== c[4] ||
    !f['LEGAL DESCRIPTION'] ||
    f['LEGAL DESCRIPTION'] !== clean(c[8]) ||
    f.ADDRESS !== clean(c[3]) ||
    html.includes('Values masked')
  )
    throw invalidSourceRecord;
  const site = address(f.ADDRESS)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: f['LEGAL DESCRIPTION'],
  }
  async function detail(name, bid) {
    const args = { id: key }
    if (bid) args.bid = bid
    if (name === 'LandData') args.isfarmland = 'false'
    const body = JSON.stringify(args)
    const expected = JSON.stringify(bid ? { ...args, bid: '0' } : args).replace(/"/g, '~')
    if (!html.includes('PopulateTable("' + name + '", \'' + expected + "')"))
      throw Error('Unlinked table ' + name)
    return table(
      JSON.parse(
        await read(name.toLowerCase(), 'Base/StaticTableData/', {
          Table: name,
          Page: 1,
          NumRows: null,
          PostData: body,
        }),
      ),
    )
  }
  return { site, property, year, key, f, detail, count: Number(c[2]) }
}
function date(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Missing deed day')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (iso <= '1900-01-01' || iso >= '2100-01-01' || new Date(iso).toISOString().slice(0, 10) !== iso)
    throw invalidSourceRecord;
  return iso
}
async function sales(parcel, read, load) {
  const { site, property, detail } = parcel
  const id = property.parcel_identifier
  const index = await detail('SalesData')
  if (!index.length) return []
  const search = async (name, criteria, Table) => {
    const html = await read(name + 'form', 'SalesSearch/GetSearchTablePartial/', {
      PageSize: 50,
      SortBy: 'ParcelNumber-Asc',
      ExcludeMultiBuildingSales: false,
      ...criteria,
    })
    if (html === null && Table === 'SalesReport') return null
    if (!html.includes('PopulateTable("SalesSearch"')) throw Error('Missing sale search')
    const response = JSON.parse(
      await read(name, 'SalesSearch/GetSearchTableData', { Page: 1, NumRows: 100, Table }),
    )
    if (Table === 'SalesReport' && response.numRecords > response.rows?.length) return []
    return table(response)
  }
  // The sales site computes map statistics before returning rows and errors on some
  // small result sets. Request one bounded map prefix, then require a complete
  // one-to-one match of exact parcel transactions to its own SalesData table.
  const rows = await search('transactions', { MapSelection1: id.slice(0, -1) }, 'SalesSearch')
  const exact = rows.filter((r) => r.cell[0] === id)
  if (exact.length !== index.length || new Set(exact.map((r) => r.id)).size !== exact.length)
    throw invalidSourceRecord;
  const history = []
  for (const { id: sid, cell: c } of exact) {
    if (!Number.isSafeInteger(sid) || sid <= 0) throw Error('Invalid sale ID')
    const name = 'sale' + sid
    const $ = load(await read(name, 'SalesSearch/ViewParcelDetailInfo', { id: String(sid) }))
    const f = {}
    $('#parcel-main-info tr').each((_, el) => {
      const cells = $(el).children('td')
      const k = clean(cells.first().text()).replace(/:$/, '')
      if (!k || Object.hasOwn(f, k)) throw Error('Ambiguous sale field')
      f[k] = clean(cells.eq(1).text())
    })
    const day = date(f['DEED DATE'])
    const price = amount(f['SALE PRICE'])
    const book = f['DEED BOOK'],
      page = f['DEED PAGE']
    const ref = index.filter((r) => clean(r.cell[1]) === book && r.cell[2] === page)
    const month = String(Number(day.slice(5, 7))),
      year = day.slice(0, 4)
    if (
      f.PARCEL !== id ||
      (f.STATE && f.STATE !== 'NC') ||
      date(c[8]) !== day ||
      amount(c[9]) !== price ||
      !/^\d+$/.test(book) ||
      !/^\d+$/.test(page) ||
      ref.length !== 1 ||
      ref[0].cell[3] !== month ||
      ref[0].cell[4] !== year ||
      amount(ref[0].cell[8]) !== price ||
      history.some((h) => h.deed.book === book && h.deed.page === page)
    )
      throw invalidSourceRecord;
    // Historical state-route references lack a house and unit. They are not
    // situs candidates. Reject conflicting numbered streets and units.
    for (const raw of [c[2], f['PROPERTY ADDRESS']]) {
      if (!site.unit_identifier && /^SR \d+(?: OFF)?$/.test(clean(raw))) continue
      checkStreet(raw, site)
    }
    const sale = { ownership_transfer_date: day }
    const deed = { book, page }
    if (f['INSTRUMENT TYPE'] === 'WD' || (!f['INSTRUMENT TYPE'] && ref[0].cell[5] === 'WD'))
      deed.deed_type = 'Warranty Deed'
    // Only allocate positive consideration for a unique deed in the same publisher's sale report.
    // A zero, incomplete result or a multi-parcel deed still supports the transfer date.
    if (price > 0 && !f['MULTI-CARD PARCEL INDICATOR'] && !/MULTI|BULK|PACKAGE/.test(f['COMMENT LINE'])) {
      // An exact-price query with too few observations can fail in ITSNet's
      // statistics calculation. Retry a bounded price interval in the same year.
      // Still require one deed, one parcel and the original exact consideration.
      let margin = 0
      const report = () =>
        search(
          'check' + sid,
          {
            MinimumDateMonth: '1',
            MaximumDateMonth: '12',
            MinimumDateYear: year,
            MaximumDateYear: year,
            SalesPriceRangeBegin: String(Math.max(0, price - margin)),
            SalesPriceRangeEnd: String(price + margin),
          },
          'SalesReport',
        )
      let matches = await report()
      if (matches === null) {
        margin = 1000
        matches = await report()
        if (matches === null) throw Error('No complete deed allocation report')
      }
      const deedRows = matches.filter(
        (r) =>
          clean(r.cell[3]).replace(/^0+/, '') === book.replace(/^0+/, '') &&
          clean(r.cell[4]).replace(/^0+/, '') === page.replace(/^0+/, ''),
      )
      if (
        deedRows.length === 1 &&
        deedRows[0].cell[0].replace(/\(\d+\)$/, '') === id &&
        date(deedRows[0].cell[5]) === day &&
        amount(deedRows[0].cell[13]) === price &&
        matches.every(
          (r) => date(r.cell[5]).slice(0, 4) === year && Math.abs(amount(r.cell[13]) - price) <= margin,
        )
      )
        sale.purchase_price_amount = price
    }
    history.push({ sale, deed, f, name })
  }
  return history.sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  )
}
async function collect(id, read, load) {
  const p = await parcel(id, read, load)
  const { property, site, key, detail } = p
  const land = (await detail('LandData')).map((r) => r.cell)
  const buildings = p.count ? await detail('BuildingData') : []
  if (!land.length || buildings.length !== p.count || buildings.length > 1)
    throw Error('Missing land or ambiguous building(s)')
  const zones = [...new Set(land.map((r) => clean(r[2])).filter(Boolean))]
  if (zones.length === 1) property.zoning = zones[0]
  const building = buildings[0]
  let elements = [],
    areas = []
  if (building) {
    const b = building.cell
    const [bid, owner] = String(building.id).split('-')
    if (owner !== key || !/^\d+$/.test(bid) || b[0] !== '1') throw Error('Wrong building')
    checkStreet(b[8], site)
    property.property_type = 'Building'
    property.build_status = 'Improved'
    if (/^(?:16|17|18|19|20)\d\d$/.test(b[1])) property.property_structure_built_year = Number(b[1])
    if (/^(?:16|17|18|19|20)\d\d$/.test(b[2])) property.property_effective_built_year = Number(b[2])
    if (amount(b[3]) + amount(b[4]) !== amount(b[5])) throw invalidSourceRecord;
    if (amount(b[3]) > 0) property.area_under_air = String(amount(b[3]))
    if (amount(b[5]) > 0) property.total_area = String(amount(b[5]))
    if (b[9] === '01') {
      property.property_usage_type = 'Residential'
      if (land.some((l) => /^SFR\b/.test(clean(l[0])))) property.number_of_units = 1
    }
    elements = (await detail('BuildingStructuralElementsData', bid)).map((r) => r.cell)
    areas = (await detail('BuildingSubareasData', bid)).map((r) => r.cell)
  }
  const codes = (await detail('TaxCodeData')).map((r) => r.cell)
  const locations = (await detail('LocationCodeData')).map((r) => r.cell)
  const history = await sales(p, read, load)
  return { ...p, land, building: building?.cell, elements, areas, codes, locations, history }
}
import { load } from 'cheerio'
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const query = caps.find((c) => c.name === 'search')?.request.json
  const id = query?.ParcelNumber || query?.parcelNumber
  if (
    !valid(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const used = new Set()
  const canonical = (obj) =>
    JSON.stringify(Object.entries(obj || {}).sort(([a], [b]) => a.localeCompare(b)))
  const src = (name) => 'source_http_request_' + name
  async function read(name, path, json) {
    const req = caps.find((c) => c.name === name)?.request
    if (
      /^check\d+form$/.test(name) &&
      req?.json &&
      json.SalesPriceRangeBegin === json.SalesPriceRangeEnd &&
      req.json.SalesPriceRangeBegin !== req.json.SalesPriceRangeEnd
    )
      return null
    if (
      !req ||
      used.has(name) ||
      req.url !== base + path.replace(/[/]$/, '') ||
      req.method !== (json ? 'POST' : 'GET') ||
      canonical(req.json) !== canonical(json) ||
      Object.keys(req.multiValueQueryString || {}).length
    )
      throw Error('Unexpected request ' + name)
    used.add(name)

    return readCapture(name)
  }
  const result = await collect(id, read, load)
  if (used.size !== caps.length) throw Error('Unverified captures')
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const written = new Set()
  async function cite(type, name, source) {
    if (!written.has(source)) {
      await writeJson(src(source), caps.find((c) => c.name === source).request)
      written.add(source)
    }
    await link(type + '_has_source_http_request', name, src(source))
  }
  async function put(type, data, source, name = type) {
    await writeJson(name, data)
    await cite(type, name, source)
    return name
  }
  async function locate(legal, source, township = null) {
    await put(
      'location',
      {
        township,
        range: null,
        block: /\bBL(?:K)?[- ]([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
        section: /\bS(?:EC)?[- ]([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
        lot: /\b(?:L|LT|LOT)[- ]?(\d+[A-Z]?)\b/.exec(legal)?.[1] || null,
      },
      source,
    )
    await link('property_has_location', 'property', 'location')
  }
  const { site, property, f, year, key, land, building, elements, areas, codes, locations, history } =
    result
  await put('property', property, 'record')
  await put('parcel', { parcel_identifier: id }, 'record')
  await link('property_has_parcel', 'property', 'parcel')
  await put('normalized_address', site, 'record')
  await link('property_has_address', 'property', 'normalized_address')
  const tw = locations.filter((c) => c[0] === 'Township')
  if (tw.length > 1) throw Error('Conflicting townships')
  await locate(property.property_legal_description_text, 'record', clean(tw[0]?.[2]) || null)
  if (tw.length) await cite('location', 'location', 'locationcodedata')
  await cite('property', 'property', 'landdata')
  if (building) await cite('property', 'property', 'buildingdata')
  await put(
    'file',
    {
      name: 'Davidson County appraisal card ' + id,
      original_url: base + 'AppraisalCard.aspx?prid=' + key,
    },
    'record',
  )
  await link('property_has_file', 'property', 'file')
  const tax = {
    tax_year: Number(year),
    property_building_amount: amount(f.BUILDING),
    property_land_amount: amount(f.LAND),
    property_market_value_amount: amount(f.MARKET),
    property_assessed_value_amount: amount(f.ASSESSED),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (building && amount(building[6]) > 0 && amount(building[6]) === tax.property_building_amount) {
    tax.building_depreciated_value_amount = amount(building[6])
    if (building[13]) tax.building_replacement_cost_amount = amount(building[13])
  }
  await put('tax', tax, 'record')
  if (building) await cite('tax', 'tax', 'buildingdata')
  await cite('tax', 'tax', 'results')
  await link('property_has_tax', 'property', 'tax')
  for (const [i, c] of codes.entries()) {
    const kind = { COUNTY: 'County', CITY: 'Municipal', FIRE: 'Fire District' }[clean(c[0])]
    if (!kind || !clean(c[2]) || clean(c[2]) === '00') continue
    const j = await put(
      'tax_jurisdiction',
      { jurisdiction_name: clean(c[2]), jurisdiction_type: kind },
      'taxcodedata',
      'tax_jurisdiction_' + i,
    )
    await link('tax_has_tax_jurisdiction', 'tax', j)
  }
  const acre = /^([\d.]+) ACRES?$/.exec(f['LAND (UNITS/TYPE)'])
  if ((acre && Number(acre[1]) > 0) || (land.length === 1 && amount(land[0][4]) > 0)) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    if (land.length === 1 && amount(land[0][4]) > 0) lot.lot_length_feet = amount(land[0][4])
    lot.lot_size_acre = acre ? Number(acre[1]) : null
    if (acre)
      lot.lot_type =
        lot.lot_size_acre > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await put('lot', lot, 'record')
    await link('property_has_lot', 'property', 'lot')
  }
  if (building) {
    const structure = {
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
    }
    structure.number_of_buildings = 1
    const all = (k) => elements.filter((e) => e[0] === k).map((e) => clean(e[1]))
    const single = (k) => (all(k).length === 1 ? all(k)[0] : '')
    const foundation = single('Foundation')
    if (foundation.includes('CRAWL')) structure.foundation_type = 'Crawl Space'
    else if (foundation === 'SLAB ON GRADE') structure.foundation_type = 'Slab on Grade'
    if (single('Sub Floor System') === 'PLYWOOD') structure.subfloor_material = 'Plywood'
    if (/^SLAB/.test(single('Sub Floor System'))) structure.subfloor_material = 'Concrete Slab'
    const roof = single('Roofing Structure')
    structure.roof_design_type =
      { HIP: 'Hip', GABLE: 'Gable', FLAT: 'Flat', GAMBREL: 'Gambrel' }[roof] || null
    if (/SHINGLE/.test(single('Roofing Cover'))) structure.roof_material_type = 'Shingle'
    if (/^METAL/.test(single('Roofing Cover'))) structure.roof_material_type = 'Metal'
    if (all('Interior Wall Construction')[0] === 'DRYWALL/SHEETROCK')
      structure.interior_wall_surface_material_primary = 'Drywall'
    for (const [key, label, map] of [
      [
        'exterior_wall_material',
        'Exterior Walls',
        {
          'FACE BRICK': 'Brick',
          'CEDAR OR REDWOOD SIDING': 'Wood Siding',
          'VINYL SIDING': 'Vinyl Siding',
          STUCCO: 'Stucco',
          'HARDY PLANK': 'Fiber Cement Siding',
        },
      ],
      [
        'flooring_material',
        'Interior Floor Cover',
        {
          CARPET: 'Carpet',
          LAMINATE: 'Laminate',
          'CERAMIC TILE': 'Ceramic Tile',
          'CERAMIC CLAY TILE': 'Ceramic Tile',
          'SHEET VINYL': 'Sheet Vinyl',
        },
      ],
    ]) {
      const materials = elements
        .filter((e) => e[0] === label)
        .sort((a, b) => parseFloat(b[3]) - parseFloat(a[3]))
      for (const [i, row] of materials.slice(0, 2).entries()) {
        const value = map[clean(row[1])]
        // The lexicon's secondary wall codes are accents and trim. Wall shares
        // alone do not indicate an accent. Retain both shares in the capture.
        if (i === 1 && (label === 'Exterior Walls' || value === 'Sheet Vinyl')) continue
        if (value) structure[key + (i === 0 ? '_primary' : '_secondary')] = value
      }
    }
    let index = 0
    for (const a of areas) {
      const desc = clean(a[1])
      const sqft = amount(a[2])
      if (desc === 'BASE LIVING AREA') structure.finished_base_area = sqft
      if (desc === 'BASEMENT, FINISHED') structure.finished_basement_area = sqft
      if (desc === 'BASEMENT, UNFINISHED') structure.unfinished_basement_area = sqft
      if (/^UPPER STORY, FINISHED$/.test(desc)) structure.finished_upper_story_area = sqft
      const space = { 'BASEMENT, UNFINISHED': 'Basement', 'BASEMENT, FINISHED': 'Basement' }[desc]
      if (!space && !/^(PORCH, (?:OPEN|SCREEN(?:ED)?)|CARPORT), (UNFINISHED|FINISHED)$/.test(desc))
        continue
      const layout = {
        space_type: null,
        space_type_index: null,
        flooring_material_type: null,
        size_square_feet: null,
        has_windows: null,
        window_design_type: null,
        window_material_type: null,
        window_treatment_type: null,
        is_finished: null,
        furnished: null,
        paint_condition: null,
        flooring_wear: null,
        clutter_level: null,
        visible_damage: null,
        countertop_material: null,
        cabinet_style: null,
        fixture_finish_quality: null,
        design_style: null,
        natural_light_quality: null,
        decor_elements: null,
        pool_type: null,
        pool_equipment: null,
        spa_type: null,
        safety_features: null,
        view_type: null,
        lighting_features: null,
        condition_issues: null,
        is_exterior: null,
        pool_condition: null,
        pool_surface_type: null,
        pool_water_quality: null,
      }
      layout.space_type =
        space ||
        (desc.startsWith('CARPORT') ? 'Carport' : desc.includes('OPEN') ? 'Open Porch' : 'Screened Porch')
      layout.is_finished = desc.endsWith(', FINISHED')
      layout.is_exterior = space !== 'Basement'
      layout.space_type_index = String(++index)
      layout.size_square_feet = sqft
      layout.building_number = Number(building[0])
      const k = await put('layout', layout, 'buildingsubareasdata', 'layout_' + index)
      await link('property_has_layout', 'property', k)
    }
    await put('structure', structure, 'buildingstructuralelementsdata')
    await cite('structure', 'structure', 'buildingdata')
    if (
      structure.finished_base_area ||
      structure.finished_basement_area ||
      structure.unfinished_basement_area ||
      structure.finished_upper_story_area
    )
      await cite('structure', 'structure', 'buildingsubareasdata')
    await link('property_has_structure', 'property', 'structure')
    const u = {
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
    }
    if (single('Air Conditioning Type') === 'CENTRAL') u.cooling_system_type = 'CentralAir'
    if (/^HEAT PUMP/.test(single('Heating Type'))) u.heating_system_type = 'HeatPump'
    if (single('Heating Fuel') === 'ELECTRIC') u.heating_fuel_type = 'Electric'
    if (Object.values(u).some(Boolean)) {
      await put('utility', u, 'buildingstructuralelementsdata')
      await link('property_has_utility', 'property', 'utility')
    }
  }
  const names = new Map()
  const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  async function owner(raw, source, sale) {
    const name = clean(raw).replace(/ (?:ETUX|ETVIR|AND|ET AL|ETALS)$/, '')
    if (
      !name ||
      /\b(?:HEIRS|ESTATE|TRUST|TRUSTEE|ETUX|ETVIR|AND|UNKNOWN|ETAL|ETALS|JR|SR|II|III|IV)\b/.test(name)
    )
      return
    let type, fields
    if (/\b(?:LLC|INC|LTD|CORP|CORPORATION|LLP|COMPANY|ASSOCIATION)\.?$/.test(name)) {
      type = 'company'
      fields = { name, sunbiz_document_number: null }
    } else {
      const m = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
      if (
        !m ||
        /\b(?:HOMES|BUILDERS|CONSTRUCTION|DEVELOPMENT|PROPERTIES|HOLDINGS|COUNTY|BANK|INVESTMENTS|GROUP|REALTY|FAMILY)\b/.test(
          name,
        )
      )
        return
      type = 'person'
      fields = {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] ? title(m[3]) : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    }
    if (!names.has(name)) names.set(name, await put(type, fields, source, type + '_' + names.size))
    else await cite(type, names.get(name), source)
    if (sale) await link('sales_history_has_' + type, sale, names.get(name))
    else await link(type + '_has_property', names.get(name), 'property')
  }
  for (const name of new Set([f['OWNER NAME 1'], f['OWNER NAME 2']])) await owner(name, 'record')
  for (const [i, h] of history.entries()) {
    const sale = await put('sales_history', h.sale, h.name, 'sales_history_' + i)
    await cite('sales_history', sale, 'salesdata')
    await cite('sales_history', sale, 'transactions')
    if (h.sale.purchase_price_amount != null)
      await cite('sales_history', sale, h.name.replace('sale', 'check'))
    await link('property_has_sales_history', 'property', sale)
    const deed = await put('deed', h.deed, h.name, 'deed_' + i)
    await link('sales_history_has_deed', sale, deed)
    for (const name of new Set(h.f.BUYER.split(' /'))) await owner(name, h.name, sale)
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
