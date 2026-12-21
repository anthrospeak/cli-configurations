const cardUrl = 'https://pbcpao.gov/Property/Details'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function pcn(v) {
  if (
    typeof v !== 'string' ||
    !/^(?:\d{8}[A-Z0-9]{9}|\d{2}-\d{2}-\d{2}-\d{2}-[A-Z0-9]{2}-[A-Z0-9]{3}-[A-Z0-9]{4})$/.test(v)
  )
    throw Error('Expected a Palm Beach PCN as text')
  return v.replace(/-/g, '')
}
function parseCard(html, id) {
  const records = [...html.matchAll(/\bvar model\s*=\s*(\{[^\r\n]+\})\s*;/g)]
  if (records.length !== 1) throw Error('Expected one public PAO assessment')
  const model = JSON.parse(records[0][1])
  const d = model.propertyDetail
  if (d?.PCN !== id || pcn(d.FormattedPCN) !== id || d.ConfidentialFlag !== 'N')
    throw invalidSourceRecord;
  // The page prints the card header separately from the serialized detail tables.
  function label(key) {
    const pattern = new RegExp('<span id="MainContent_lbl' + key + '">([^<]*)</span>', 'g')
    const header = html.slice(html.indexOf('<span id="MainContent_lblLocation"')).split('</table>')[0]
    const values = [...header.matchAll(pattern)]
    if (values.length !== 1) throw Error('Missing or duplicate card label ' + key)
    return clean(
      values[0][1]
        .replace(/&amp;/g, '&')
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&nbsp;/g, ' '),
    )
  }
  if (pcn(label('PCN')) !== id) throw invalidSourceRecord;
  for (const key of ['Location', 'LegalDesc', 'SaleDate', 'Book', 'Page'])
    if (clean(d[key]) !== label(key)) throw Error('Conflicting ' + key)
  if (
    !clean(d.LegalDesc) ||
    !/^0*[1-9]\d*[A-Z]? .+/.test(clean(d.Location)) ||
    /\b(?:UNKNOWN|NOT ASSIGNED|NO ADDRESS|UNASSIGNED|UNAVAILABLE|CONFIDENTIAL|VACANT|TBD|REDACTED|NONE|NULL|UNDETERMINED)\b/i.test(
      d.Location,
    )
  )
    throw invalidSourceRecord;
  return model
}
function dateOf(raw) {
  const pieces = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(raw))
  if (!pieces) throw Error('Missing date')
  const iso = pieces[3] + '-' + pieces[1].padStart(2, '0') + '-' + pieces[2].padStart(2, '0')
  const date = new Date(iso)
  if (date.toISOString().slice(0, 10) !== iso || date.getTime() > Date.now()) throw invalidSourceRecord;
  return iso
}
function address(line) {
  const words = clean(line).toUpperCase().split(' ')
  const number = words.shift()
  const at = words.findIndex((w) => /^(?:UNIT|STE|APT|#.*)$/.test(w))
  const unit =
    at < 0
      ? null
      : words
          .splice(at)
          .join(' ')
          .replace(/^(?:(?:UNIT|STE|APT) |#\s*)/, '')
  const dir = /^(N|NE|E|SE|S|SW|W|NW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pl Pkwy Rd Run Sq St Ter Trl Way Pt Cv Aly Plz Row Path Drs Xing Bnd Trce Isle Vw Walk Mews Gln Lndg Grv'.split(
      ' ',
    )
  const type = types.find((x) => x.toUpperCase() === words.at(-1))
  if (type) words.pop()
  if (
    !/^0*[1-9]\d*[A-Z]?$/.test(number) ||
    !words.length ||
    !/[A-Z]/.test(words.join(' ')) ||
    /\b(?:UNK|UNNAMED|UNDETERMINED|NO SITUS|NO STREET|NOT AVAILABLE|PENDING|TBA|UNASSIGNED|UNKNOWN|PLACEHOLDER|ADDRESS NOT FOUND|AND|OR|TO)\b/.test(
      words.join(' '),
    ) ||
    !type ||
    words.some((w) => dir.test(w) || !/^[A-Z0-9'-]+$/.test(w)) ||
    (unit !== null &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(UNIT|APT|STE|NONE|UNKNOWN|TBD|0+)$/.test(unit)))
  )
    throw invalidSourceRecord;
  // Municipality and owner mailing lines are not part of Location Address.
  return {
    street_number: number,
    street_name: words.join(' '),
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    state_code: 'FL',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Palm Beach',
    country_code: 'US',
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const query = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'card' ||
    req?.url !== cardUrl ||
    req.method !== 'GET' ||
    Object.keys(query || {}).length !== 1 ||
    query.parcelId?.length !== 1
  )
    throw invalidSourceRecord;
  const id = pcn(query.parcelId[0])
  const html = await readCapture('card')
  const model = parseCard(html, id)
  const d = model.propertyDetail
  const site = address(d.Location)
  const legalUnits = [...clean(d.LegalDesc).matchAll(/\bUNIT ([A-Z0-9-]+)\b/g)]
  if (site.unit_identifier && legalUnits.some((m) => m[1] !== site.unit_identifier))
    throw invalidSourceRecord;
  if (!/^\d{2}-\d{2}-\d{2}-\d{2}-/.test(d.FormattedPCN)) throw Error('Missing PCN segments')

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to + '_' + type })
  await writeJson('source_http_request_card', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request_card',
    input.capture_documents.card,
  )
  async function emit(name, obj) {
    await writeJson(name, obj)
    await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, 'source_http_request_card')
  }
  await emit('normalized_address', site)

  function amount(v) {
    if (v == null || clean(v) === '') return null
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(clean(v)) || !Number.isFinite(Number(v)))
      throw Error('Invalid numeric assessment field')
    return Number(v)
  }
  const legal = clean(d.LegalDesc)
  const numbers = model.structuralDetails?.BuildingNumbers || []
  const elements = model.structuralDetails?.StructuralElements || []
  const year = elements.filter((x) => clean(x.ElementName) === 'Year Built' && clean(x.ElementValue))
  if (year.some((x) => !numbers.includes(x.BuildingNumber)) || year.length > numbers.length)
    throw invalidSourceRecord;
  const built = numbers.length === 1 && year.length === 1 ? amount(year[0].ElementValue) : null
  const usage = {
    'SINGLE FAMILY': 'Residential',
    TOWNHOUSE: 'Residential',
    CONDOMINIUM: 'Residential',
    RETIREMENT: 'Retirement',
  }[clean(d.UseCodeDesc)]
  const form = d.UseCodeDesc === 'TOWNHOUSE' ? 'TownhouseRowhouse' : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    subdivision: clean(d.Subdivision) || undefined,
    zoning: clean(d.Zoning) || undefined,
    property_structure_built_year: built || undefined,
    build_status: built ? 'Improved' : undefined,
    number_of_units: amount(d.Units) || undefined,
    property_usage_type: usage,
    structure_form: form,
  })

  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', {
    name: 'Palm Beach County Property Appraiser assessment',
    original_url: cardUrl + '?parcelId=' + id,
  })
  await link('property_has_file', 'property', 'file')
  // https://pbcpao.gov/pcn-info.htm documents positions 3–8 and the implicit PLSS directions.
  // Later segments can encode buildings or floors, so take block and lot only from the legal.
  const [, range, township, section] = d.FormattedPCN.split('-')
  const lot = /\b(?:LOT|LT) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  const block = /\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  await emit('location', {
    section: +section > 0 && +section <= 36 ? section : null,
    township: +township ? township + 'S' : null,
    range: +range ? range + 'E' : null,
    block,
    lot,
  })
  await link('property_has_location', 'property', 'location')
  // Do not positionally zip the three tables. The assessment year controls each row.
  const years = new Map()
  for (const key of ['taxInfo', 'assessmentInfo', 'appraisalInfo'])
    for (const row of model[key]) {
      const y = amount(row.TaxYear)
      if (!Number.isInteger(y) || y < 1800 || y > new Date().getUTCFullYear() + 1)
        throw invalidSourceRecord;
      if (!years.has(y)) years.set(y, { tax_year: y })
      const item = years.get(y)
      if (item[key]) throw Error('Duplicate year in ' + key)
      item[key] = row
    }
  if (!years.size) throw invalidSourceRecord;
  for (const [y, rows] of years) {
    const { taxInfo: t = {}, assessmentInfo: a = {}, appraisalInfo: v = {} } = rows
    const name = 'tax_' + y
    const tax = {
      tax_year: y,
      property_building_amount: amount(v.ImprovementValue),
      monthly_tax_amount: null,
      period_end_date: null,
      period_start_date: null,
    }
    // Cards can show a market total with no component allocation.
    const b = amount(v.ImprovementValue),
      land = amount(v.LandValue),
      total = amount(v.TotalMarketValue)
    const unallocated = b === 0 && land === 0 && total > 0
    if (unallocated) tax.property_building_amount = null
    else if (b !== null && land !== null && total !== null && Math.abs(b + land - total) > 1)
      throw Error('Conflicting appraisal components')
    const assessed = amount(a.AssessedValue),
      exemption = amount(a.ExemptionAmount),
      taxable = amount(a.TaxableValue)
    if (
      [assessed, exemption, taxable].every((v) => v !== null) &&
      !amount(a.PenaltyAmount) &&
      Math.abs(assessed - exemption - taxable) > 1
    )
      throw invalidSourceRecord;
    if ([b, land, total, assessed, exemption, taxable, amount(t.TotalTaxValue)].every((v) => v === null))
      throw invalidSourceRecord;
    const ad = amount(t.AdValoremTax),
      other = amount(t.NonAdValoremTax),
      bill = amount(t.TotalTaxValue)
    if (ad !== null && other !== null && bill !== null && Math.abs(ad + other - bill) > 1)
      throw invalidSourceRecord;
    for (const [k, raw] of Object.entries({
      property_market_value_amount: v.TotalMarketValue,
      property_land_amount: unallocated ? null : v.LandValue,
      property_assessed_value_amount: a.AssessedValue,
      property_exemption_amount: a.ExemptionAmount,
      property_taxable_value_amount: a.TaxableValue,
      yearly_tax_amount: t.TotalTaxValue,
    }))
      if (amount(raw) != null) tax[k] = amount(raw)
    await emit(name, tax)
    await link('property_has_tax', 'property', name)
  }
  const parties = new Map()
  const title = (part) => part.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  const tail = clean(d.AddressLine3).match(/^([A-Z '-]+) ([A-Z]{2}) (\d{5})(?: (\d{4}))?$/)
  let mail
  if (tail && !clean(d.AddressLine2) && clean(d.AddressLine1)) {
    try {
      mail = address(d.AddressLine1)
      mail.city_name = tail[1]
      mail.postal_code = tail[3]
      delete mail.county_name
      mail.state_code = tail[2]
      mail.plus_four_postal_code = tail[4] || null
    } catch {
      /* Unstructured mail does not affect situs. */
    }
  }
  let mailed = false
  async function party(raw, sale) {
    const value = clean(raw).replace(/\s*&$/, '')
    if (
      !value ||
      /\b(?:ASSOCIATES|GROUP|HOLDINGS|INVESTMENTS|SCHOOL|CITY|COUNTY|CHURCH)$/.test(value) ||
      /\b(?:TRUST|TR|ESTATE|ET AL|HEIRS|UNKNOWN|CONFIDENTIAL)\b/.test(value)
    )
      return
    const company = /\b(?:L\.?L\.?C|INC|CORP|LTD|LLP|LP|CORPORATION|BANK|ASSOCIATION)\.?$/.test(value)
    const person = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z]))?$/.exec(value)
    if (!company && !person) return
    const kind = company ? 'company' : 'person'
    if (!parties.has(value)) {
      const key = kind + '_' + parties.size
      parties.set(value, key)
      await emit(
        key,
        company
          ? { name: value, sunbiz_document_number: null }
          : {
              first_name: title(person[2]),
              last_name: title(person[1]),
              middle_name: person[3] || null,
              prefix_name: null,
              suffix_name: null,
              birth_date: null,
              us_citizenship_status: null,
              veteran_status: null,
            },
      )
    }
    const name = parties.get(value)
    if (sale) await link('sales_history_has_' + kind, sale, name)
    else {
      await link(kind + '_has_property', name, 'property')
      if (mail) {
        if (!mailed) await emit('normalized_address_1', mail)
        mailed = true
        await link(kind + '_has_mailing_address', name, 'normalized_address_1')
      }
    }
  }
  if (clean(d.OwnerName) && clean(model.ownerInfo?.[0]) !== clean(d.OwnerName))
    throw Error('Conflicting primary owner')
  for (const raw of new Set(model.ownerInfo)) await party(raw)
  const land = model.landDetails?.length === 1 ? model.landDetails[0] : null
  if (land && amount(land.SqFt) > 0) {
    const lot = {
      ...{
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
      },
      lot_area_sqft: amount(land.SqFt),
      lot_size_acre: amount(land.Acres) || undefined,
      lot_type: +land.SqFt > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: amount(land.Front) || null,
      lot_width_feet: amount(land.Depth) || null,
    }
    for (const x of model.extraDetails || []) {
      if (x.Description === 'Paving- Asphalt') lot.paving_type = 'Asphalt'
      if (/Fence- Chain Link/.test(x.Description)) {
        lot.fencing_type = 'ChainLink'
        lot.fence_height = /\b([34568]ft|10ft|12ft)\b/.exec(x.Description)?.[1] || null
      }
    }
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const sales = (model.salesInfo || []).filter((x) => !x.NoSalesInfo)
  const digits = (v) => clean(v).replace(/^0+(?=\d)/, '')
  if (!sales.length && clean(d.SaleDate)) throw invalidSourceRecord;
  if (
    sales.length &&
    (clean(sales[0].SaleDate) !== clean(d.SaleDate) ||
      ['Page', 'Book'].some((k) => digits(sales[0][k]) !== digits(d[k])))
  )
    throw invalidSourceRecord;
  const table = html.split('id="salesTable"')[1]?.split('</table>')[0] || ''
  const printed = [...table.matchAll(/<tr>\s*<td>([\s\S]*?)<\/tr>/g)]
  if (sales.length && printed.length !== sales.length) throw invalidSourceRecord;
  const instruments = new Set()
  for (const [i, row] of sales.entries()) {
    const name = 'sales_history_' + i
    const price = amount(row.Price)
    const date = dateOf(row.SaleDate)
    if (i && date > dateOf(sales[i - 1].SaleDate)) throw invalidSourceRecord;
    const fields = printed[i][1]
      .split('</td>')
      .map((v) => clean(v.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')))
    if (
      dateOf(fields[0]) !== date ||
      amount(fields[1].replace(/[$,]/g, '')) !== price ||
      fields[3] !== clean(row.SaleType) ||
      (row.ConfidentialFlag === 'N' && fields[4]?.replace(/&#39;/g, "'") !== clean(row.OwnerName))
    )
      throw invalidSourceRecord;
    if (clean(row.Book) && clean(row.Page)) {
      const key = clean(row.Book) + ' / ' + clean(row.Page)
      if (fields[2] !== key || instruments.has(key)) throw Error('Conflicting transfer book/page')
      instruments.add(key)
    }
    await emit(name, { ownership_transfer_date: date, purchase_price_amount: price ?? undefined })
    await link('property_has_sales_history', 'property', name)

    const kind = {
      'WARRANTY DEED': 'Warranty Deed',
      'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
      'QUIT CLAIM': 'Quitclaim Deed',
      'LIFE ESTATE': 'Life Estate Deed',
      'DEED OF TRUST': 'Deed of Trust',
      'TAX DEED': 'Tax Deed',
      'CORRECTIVE DEED': 'Correction Deed',
      'TRUSTEE DEED': "Trustee's Deed",
    }[clean(row.SaleType)]
    if (clean(row.Book) && clean(row.Page)) {
      const deed = 'deed_' + i
      await emit(deed, { book: clean(row.Book), page: clean(row.Page), deed_type: kind })
      await link('sales_history_has_deed', name, deed)
      const ref =
        /href="(https:\/\/erec\.mypalmbeachclerk\.com\/Search\/DocumentAndInfoByBookPage\?Key=Assessor&booktype=O&booknumber=(\d+)&pagenumber=(\d+))"/i.exec(
          printed[i][1].replace(/&amp;/g, '&'),
        )
      if (ref) {
        if (digits(ref[2]) !== digits(row.Book) || digits(ref[3]) !== digits(row.Page))
          throw invalidSourceRecord;
        const file = 'file_' + i
        await emit(file, {
          name: 'Official Records ' + clean(row.Book) + ' / ' + clean(row.Page),
          original_url: ref[1],
        })
        await link('deed_has_file', deed, file)
      }
    }
    if (row.ConfidentialFlag === 'N') await party(row.OwnerName, name)
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (
    new Set(numbers).size !== numbers.length ||
    elements.some((x) => !numbers.includes(x.BuildingNumber))
  )
    throw Error('Conflicting building numbers')
  let index = 0
  const counts = new Map()
  const blankLayout = {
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
  for (const [n, key] of numbers.entries()) {
    const number = amount(key)
    if (!number) throw Error('Missing building number')
    const parts = elements.filter((x) => x.BuildingNumber === key)
    const values = Object.create(null)
    for (const row of parts) {
      const k = clean(row.ElementName),
        v = clean(row.ElementValue)
      if (!v) continue
      if (values[k] !== undefined) {
        if (/^(BAS |FUS |UBM |UBS |UUS )/.test(k)) {
          values[k] = amount(values[k]) + amount(v)
          continue
        }
        if (row.DetailsSection === 'Top' || ['Area Under Air', 'Total Square Footage'].includes(k))
          throw invalidSourceRecord;
      }
      values[k] = v
    }
    const size = amount(values['Total Square Footage']),
      air = amount(values['Area Under Air'])
    if (!size || air > size || (numbers.length === 1 && amount(d.SqFt) > 0 && amount(d.SqFt) !== size))
      throw invalidSourceRecord;
    const layout = 'layout_' + ++index
    await emit(layout, {
      ...blankLayout,
      space_type: 'Building',
      space_type_index: String(n + 1),
      building_number: number,
      built_year: amount(values['Year Built']) || undefined,
      size_square_feet: size,
      area_under_air_sq_ft: air,
      is_exterior: false,
      is_finished: true,
    })
    await link('property_has_layout', 'property', layout)
    const structure = {
      ...{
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
      },
      number_of_buildings: numbers.length,
      number_of_stories: amount(values.Stories),
      finished_base_area: amount(values['BAS Base Area']),
      finished_upper_story_area: amount(values['FUS Finished Upper Story']),
    }
    for (const [i, side] of [
      [1, 'primary'],
      [2, 'secondary'],
    ]) {
      const wall = values['Exterior Wall ' + i] || ''
      if (i === 1)
        structure.exterior_wall_material_primary = /STUCCO/.test(wall)
          ? 'Stucco'
          : /WOOD SIDING/.test(wall)
            ? 'Wood Siding'
            : null

      if (i === 1)
        structure.primary_framing_material = /MSY: CB/.test(wall)
          ? 'Concrete Block'
          : /^WSF:/.test(wall)
            ? 'Wood Frame'
            : null
      structure['flooring_material_' + side] =
        { CARPETING: 'Carpet', 'SOLID HARDWOOD': 'Solid Hardwood', 'CERAMIC TILE': 'Ceramic Tile' }[
          values['Floor Type ' + i]
        ] || null
      structure['interior_wall_surface_material_' + side] =
        { DRYWALL: 'Drywall', PLASTER: 'Plaster' }[values['Interior Wall ' + i]] || null
    }
    // The PAO combines ceramic and quarry tiles and does not distinguish engineered from solid hardwood.
    if (values['Roof Structure'] === 'WOOD TRUSS') structure.roof_structure_material = 'Wood Truss'
    if (values['Roof Structure'] === 'FLAT') structure.roof_design_type = 'Flat'
    if (values['Roof Cover'] === 'CONCRETE TILE') structure.roof_covering_material = 'Concrete Tile'
    structure.roof_material_type =
      {
        'CONCRETE TILE': 'Tile',
        'ASPHALT/COMPOSITION': 'Composition',
        'ROLLED COMPOSITION': 'Composition',
      }[values['Roof Cover']] || null
    const structureKey = 'structure_' + n
    await emit(structureKey, structure)
    if (numbers.length === 1) await link('property_has_structure', 'property', structureKey)
    await link('layout_has_structure', layout, structureKey)
    if (values['Heat Fuel'] === 'ELECTRIC' || values['Heat Type'] === 'FORCED AIR DUCT') {
      const utility = {
        ...{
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
        },
        heating_fuel_type: values['Heat Fuel'] === 'ELECTRIC' ? 'Electric' : null,
        heating_system_type: values['Heat Type'] === 'FORCED AIR DUCT' ? 'Central' : null,
      }

      const utilityKey = 'utility_' + n
      await emit(utilityKey, utility)
      if (numbers.length === 1) await link('property_has_utility', 'property', utilityKey)
      await link('layout_has_utility', layout, utilityKey)
    }
    const extras = numbers.length === 1 ? model.extraDetails || [] : []
    async function space(type, exterior, size = null, year = null, finished = true) {
      counts.set(type, (counts.get(type) || 0) + 1)
      const name = 'layout_' + ++index
      const room = {
        ...blankLayout,
        space_type: type,
        space_type_index: String(counts.get(type)),
        building_number: number,
        is_finished: finished,
        is_exterior: exterior,
        size_square_feet: size,
        built_year: year || undefined,
      }
      await emit(name, room)
      await link('layout_has_layout', layout, name)
      await link('property_has_layout', 'property', name)
    }
    for (const [key, type] of [
      ['Bed Rooms', 'Bedroom'],
      ['Full Baths', 'Full Bathroom'],
      ['Half Baths', 'Half Bathroom / Powder Room'],
    ]) {
      const count = amount(values[key]) || 0
      if (!Number.isInteger(count) || count > 100) throw Error('Invalid room count')
      for (let n = 0; n < count; n++) await space(type, false)
    }

    for (const el of parts) {
      const key = clean(el.ElementName)
      if (key === 'FOP Finished Open Porch') {
        const features = extras.filter((x) => x.Description === 'Finished Open Porch')
        const sum = parts
          .filter((x) => clean(x.ElementName) === key)
          .reduce((s, x) => s + amount(x.ElementValue), 0)
        const year =
          features.length === 1 && amount(features[0].FeatureUnits) === sum
            ? amount(features[0].YrBuilt)
            : null
        await space('Open Porch', true, amount(el.ElementValue), year)
      }
      if (key === 'FGR Finished Garage') await space('Attached Garage', false, amount(el.ElementValue))
      if (key === 'UDG Unfinished Det. Garage')
        await space('Detached Garage', false, amount(el.ElementValue), null, false)
    }
    for (const x of extras) {
      const type = { Patio: 'Patio', Deck: 'Deck' }[clean(x.Description)]
      if (type) await space(type, true, null, amount(x.YrBuilt))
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
