import { load } from 'cheerio'

function parcelIdentity(html, $, request) {
  const matches = [...html.matchAll(/\bvar\s+g_strap\s*=\s*["'](\d{6}[A-Z0-9]{12})["']/g)]
  const strap = matches[0]?.[1]
  const query = request?.multiValueQueryString?.s
  if (matches.length !== 1 || request?.url !== 'https://www.pcpao.gov/property-details' ||
      request.method !== 'GET' || query?.length !== 1 || strap !== query[0]) {
    return null
  }
  const local = strap.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3-$2-$1-$4-$5-$6')
  if ($('[id="pacel_no"]').length !== 1 || $('#pacel_no').text().trim() !== local) {
    return null
  }
  return strap
}

const suffixes = ['Ave','Blvd','Cir','Ct','Dr','Hwy','Ln','Pkwy','Pl','Rd','St','Ter','Trl','Way']
function situs($) {
  const lines = ($('#site_address').html() || '').split(/<br\s*\/?>/i).map(s => s.trim().replace(/\s+/g,' ').toUpperCase())
  const city = lines[1]?.match(/^([A-Z][A-Z .'-]*),\s*FL\s+(\d{5})(?:-(\d{4}))?(?: \(UNINCORPORATED\))?$/)
  const fields = lines[0].split(/\s*#\s*/)
  const [street, unit] = fields
  if ($('[id="site_address"]').length !== 1 || lines.length !== 2 || !city || city[2] === '00000' ||
      !/^[A-Z0-9 .'-]+$/.test(street) || fields.length > 2 ||
      (fields.length === 2 && !/^[A-Z0-9][A-Z0-9 .-]*$/.test(unit))) return null
  const parts = street.split(' ')
  const number = /^[1-9]\d*[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  if (!number || !parts.length || !/[A-Z]/.test(parts.join(' ')) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|VACANT|NO ADDRESS|NO SITE ADDRESS|N A|TBD)$/.test(parts.join(' ')) ||
      (parts.length === 1 && suffixes.some(s => s.toUpperCase() === parts[0]))) return null
  return {
    city_name: city[1], county_name: 'Pinellas', country_code: 'US', state_code: 'FL',
    postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_name: parts.join(' '), street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null
  }
}

function tableRows($, id, headers) {
  const table = $('[id="' + id + '"]')
  if (!table.length) return []
  const actual = table.find('thead th').toArray().map(cell => $(cell).text().trim().replace(/\s+/g,' '))
  if (table.length !== 1 || actual.join('|') !== headers) return null
  const rows = table.find('tbody tr').toArray().map(row =>
    $(row).children('td').toArray().map(cell => $(cell).text().trim())
  )
  return rows.every(row => row.length === actual.length) ? rows : null
}
function amountOf(text) {
  return /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text) ? Number(text.replace(/[$,]/g,'')) : null
}

function calendarDate(year, month, day) {
  const iso = [year, String(month).padStart(2,'0'), String(day).padStart(2,'0')].join('-')
  if (!/^(?:18|19|20)\d\d-/.test(iso) || !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0,10) !== iso) return null
  return iso
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const html = await readCapture('property-detail')
  const request = input.captures.captures.find(c => c.name === 'property-detail')?.request
  const $ = load(html)
  const strap = parcelIdentity(html, $, request)
  if (!strap) return reject('INVALID_PARCEL_IDENTITY')
  const address = situs($)
  if (!address) return reject('INVALID_PROPERTY_SITUS')
  const parcel_identifier = strap.replace(/^(.{2})(.{2})(.{2})(.{5})(.{3})(.{4})$/, '$1 $2 $3 $4 $5 $6')
  const use = $('#property_use').text().trim()
  const units = $('#tlu').text().trim().replace(/,/g, '')
  const years = [...new Set($('#Yrb').text().split('|').map(value => value.trim()))]
  const buildings = $('#tbs').text().trim().replace(/,/g, '')
  if (!use || !/^\d+$/.test(buildings)) return reject('INVALID_PROPERTY_DETAILS')
  const built = Number(buildings) > 0
  const condo = /^04\d{2}\b/.test(use) && /condominium/i.test(use)
  const property = {
    parcel_identifier,
    property_type: condo ? 'Unit' : built ? 'Building' : 'LandParcel',
    property_legal_description_text: $('#legal_full_desc').attr('value')?.trim() || $('#legal_desc').attr('value')?.trim() || null
  }
  if (condo) property.ownership_estate_type = 'Condominium'
  if (/^0[1-8]\d{2}\b/.test(use)) property.property_usage_type = 'Residential'
  if (built) property.build_status = 'Improved'
  if (/^[1-9]\d*$/.test(units)) property.number_of_units = Number(units)
  if (years.length === 1 && /^(18|19|20)\d{2}$/.test(years[0])) property.property_structure_built_year = Number(years[0])
  if (/^0310\b/.test(use) && Number(units) > 10) property.structure_form = 'MultiFamilyMoreThan10'
  if (/^1000\s+Vacant Commercial Land/i.test(use)) {
    property.property_usage_type = 'Commercial'
    if ($('#tbs').text().trim() === '0') property.build_status = 'VacantLand'
  }
  const subdivision = property.property_legal_description_text?.match(/^(.+) BLK \w+, LOT \w+\b/i)
  if (subdivision) property.subdivision = subdivision[1]

  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  const transfers = tableRows($, 'tblSalesHistory', 'Sale Date|Price|Qualified / Unqualified|Vacant / Improved|Grantor|Grantee|Book / Page')
  if (!transfers) return reject('INVALID_SALES_TABLE')
  const sales = []
  const seen = new Set()
  for (const row of transfers) {
    const [date, amount] = row
    const key = JSON.stringify(row)
    if (seen.has(key)) continue
    seen.add(key)
    const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(date)
    const month = match && months.indexOf(match[2]) + 1
    const transferDate = month && calendarDate(match[3], month, match[1])
    if (!transferDate) return reject('INVALID_SALE_DATE')
    const price = amountOf(amount)
    if (amount && price == null) return reject('INVALID_SALE_PRICE')
    const sale = {
      ownership_transfer_date: transferDate,
      ...(price != null ? { purchase_price_amount: price } : {})
    }
    sales.push({ sale, row })
  }
  const land = tableRows($, 'tblLandInformation', 'Property Use|Land Dimensions|Unit Value|Units|Method|Total Adjustments|Adjusted Value')
  if (!land) return reject('INVALID_LAND_TABLE')

  await writeJson('source_http_request', request)
  async function link(type, from, to) {
    await writeRelationship({ type, name: from + '_to_' + to, from, to })
  }
  async function writeEntity(type, name, entity, linkProperty = true) {
    await writeJson(name, entity)
    await writeRelationship({
      type: type + '_has_source_http_request', name: name + '_source',
      from: name, to: 'source_http_request'
    })
    if (type !== 'property' && linkProperty) {
      await writeRelationship({
        type: 'property_has_' + type, name: 'property_has_' + name,
        from: 'property', to: name
      })
    }
  }
  await writeEntity('property', 'property', property)

  await writeJson('normalized_address', address)
  await writeRelationship({
    type: 'normalized_address_has_source_http_request', name: 'address_source',
    from: 'normalized_address', to: 'source_http_request'
  })
  await writeRelationship({
    type: 'property_has_address', name: 'property_address', from: 'property', to: 'normalized_address'
  })
  const [range, township, section] = parcel_identifier.split(' ')
  const plat = property.property_legal_description_text?.match(/\bBLK (\w+), LOT (\w+)\b/i)
  await writeEntity('location', 'location', {
    township: township + 'S', range: range + 'E', section,
    block: plat?.[1] || null, lot: plat?.[2] || null
  })
  await writeEntity('parcel', 'parcel', { parcel_identifier })

  function rows(table) {
    return $(table).find('tbody tr').toArray().map(row =>
      $(row).children('td').toArray().map(cell => $(cell).text().trim()))
  }
  function integer(text) {
    const digits = text?.replace(/,/g, '')
    return /^\d+$/.test(digits) ? Number(digits) : null
  }

  const area = $('#sw').text().match(/([\d,]+)\s*sf\s*\|[^\d]*([\d.]+)\s*acres?\b/i)
  if (area && integer(area[1]) && Number(area[2]) > 0) {
    const dimensions = land.length === 1 && land[0][1]?.match(/^(\d+)\s*x\s*(\d+)$/i)
    const lotData = {
      lot_type: Number(area[2]) > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: integer(area[1]), lot_size_acre: Number(area[2]),
      lot_length_feet: Number(dimensions?.[1]) || null, lot_width_feet: Number(dimensions?.[2]) || null,
      landscaping_features: null, view: null, fencing_type: null, fence_height: null,
      fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null
    }
    const paving = rows('#tblExtraFeatures').filter(([description]) => description === 'ASPHALT')
    if (paving.length === 1) lotData.paving_type = 'Asphalt'
    await writeEntity('lot', 'lot', lotData)
  }

  // County supports multiple property transfers and their deeds. The standalone
  // sales group only has a single direct property link and no deed relationship.
  const companies = new Map()
  async function company(label) {
    const name = label?.replace(/\s+TRE$/i, '').trim()
    if (!/\b(?:LLC|INC|LTD|CORP|AUTHORITY|BANK|APARTMENTS|INVESTORS)\.?$/i.test(name)) return null
    if (!companies.has(name)) {
      const key = 'company_' + (companies.size + 1)
      companies.set(name, key)
      await writeEntity('company', key, { name, sunbiz_document_number: null }, false)
    }
    return companies.get(name)
  }
  const owner = await company($('#first_second_owner').contents().first().text().trim())
  if (owner) {
    await link('company_has_property', owner, 'property')
    // Keep the corporate mailing address separate from the canonical property situs.
    const mailing = $('#mailling_add').html()?.toUpperCase().split(/<BR\s*\/?>/) ?? []
    const line = mailing[0]?.trim().match(/^(\d+[A-Z]?)\s+([A-Z0-9 .'-]+?)\s+([A-Z]+)(?:\s+((?:STE|FL|UNIT|APT) [A-Z0-9-]+))?$/)
    const place = mailing[1]?.trim().match(/^([A-Z .'-]+),\s*([A-Z]{2})\s+(\d{5})(?:-(\d{4}))?$/)
    const kind = suffixes.find(value => value.toUpperCase() === line?.[3])
    if (mailing.length === 2 && line && place && kind) {
      const parts = line[2].split(/\s+/)
      const pre = parts.length > 1 && /^(N|S|E|W|NE|NW|SE|SW)$/.test(parts[0]) ? parts.shift() : null
      await writeEntity('normalized_address', 'normalized_address_mailing', {
        street_number: line[1], street_name: parts.join(' '), street_suffix_type: kind,
        street_pre_directional_text: pre, street_post_directional_text: null,
        unit_identifier: line[4] || null, route_number: null, country_code: 'US',
        city_name: place[1], state_code: place[2], postal_code: place[3], plus_four_postal_code: place[4] || null
      }, false)
      await link('company_has_mailing_address', owner, 'normalized_address_mailing')
    }
  }

  for (const [index, { sale: transfer, row }] of sales.entries()) {
    const [, , , , grantor, grantee, reference] = row
    const sale = 'sales_history_' + (index + 1)
    await writeEntity('sales_history', sale, transfer)
    for (const party of new Set([await company(grantor), await company(grantee)])) {
      if (party) await link('sales_history_has_company', sale, party)
    }
    const record = reference?.match(/^(\d+)\s*\/\s*(\d+)$/)
    if (!record || !Number(record[1]) || !Number(record[2])) continue
    const deed = 'deed_' + (index + 1)
    const file = 'file_' + (index + 1)
    await writeEntity('deed', deed, { book: record[1], page: record[2] }, false)
    await link('sales_history_has_deed', sale, deed)
    const href = $('#tblSalesHistory a').toArray().find(a => $(a).text().trim() === reference)
    const url = href && $(href).attr('href')
    if (/^https:\/\/(?:www\.)?pcpao\.gov\/dal\/dalapi\/getCocDeedBkPg\?bk=\d+&pg=\d+$/.test(url) &&
        url.endsWith('?bk=' + record[1] + '&pg=' + record[2])) {
      await writeEntity('file', file, { name: 'Pinellas recorded deed ' + reference, original_url: url }, false)
      await link('deed_has_file', deed, file)
    }
  }

  function empty(keys) {
    return Object.fromEntries(keys.map(key => [key, null]))
  }
  const structureFields = [
    'architectural_style_type', 'attachment_type', 'exterior_wall_material_primary',
    'exterior_wall_material_secondary', 'exterior_wall_condition', 'exterior_wall_insulation_type',
    'flooring_material_primary', 'flooring_material_secondary', 'subfloor_material',
    'flooring_condition', 'interior_wall_structure_material', 'interior_wall_surface_material_primary',
    'interior_wall_surface_material_secondary', 'interior_wall_finish_primary', 'interior_wall_finish_secondary',
    'interior_wall_condition', 'roof_covering_material', 'roof_underlayment_type',
    'roof_structure_material', 'roof_design_type', 'roof_condition',
    'roof_age_years', 'gutters_material', 'gutters_condition',
    'roof_material_type', 'foundation_type', 'foundation_material',
    'foundation_waterproofing', 'foundation_condition', 'ceiling_structure_material',
    'ceiling_surface_material', 'ceiling_insulation_type', 'ceiling_height_average',
    'ceiling_condition', 'exterior_door_material', 'interior_door_material',
    'window_frame_material', 'window_glazing_type', 'window_operation_type',
    'window_screen_material', 'primary_framing_material', 'secondary_framing_material',
    'structural_damage_indicators'
  ]
  const utilityFields = [
    'cooling_system_type', 'heating_system_type', 'public_utility_type',
    'sewer_type', 'water_source_type', 'plumbing_system_type',
    'plumbing_system_type_other_description', 'electrical_panel_capacity', 'electrical_wiring_type',
    'hvac_condensing_unit_present', 'electrical_wiring_type_other_description', 'solar_panel_type',
    'solar_panel_type_other_description', 'smart_home_features', 'smart_home_features_other_description',
    'hvac_unit_condition', 'hvac_unit_issues'
  ]
  const layoutFields = [
    'space_type', 'space_type_index', 'flooring_material_type',
    'size_square_feet', 'has_windows', 'window_design_type',
    'window_material_type', 'window_treatment_type', 'is_finished',
    'furnished', 'paint_condition', 'flooring_wear',
    'clutter_level', 'visible_damage', 'countertop_material',
    'cabinet_style', 'fixture_finish_quality', 'design_style',
    'natural_light_quality', 'decor_elements', 'pool_type',
    'pool_equipment', 'spa_type', 'safety_features',
    'view_type', 'lighting_features', 'condition_issues',
    'is_exterior', 'pool_condition', 'pool_surface_type',
    'pool_water_quality'
  ]
  const buildingCount = integer($('#tbs').text().trim())
  for (const element of $('[id^="structural_"]').toArray()) {
    const index = $(element).attr('id').match(/^structural_(\d+)$/)?.[1]
    if (!index) continue
    const drawing = '/dal/blob/getBuilding/' + strap + '/' + index
    if ($(element).find('img').toArray().some(img => $(img).attr('src') === drawing)) {
      await writeEntity('file', 'file_building_' + index, {
        name: 'Building ' + index + ' diagram', document_type: 'PropertyImage',
        original_url: 'https://www.pcpao.gov' + drawing
      })
    }
    const tables = $(element).find('table')
    const features = Object.fromEntries(rows(tables.eq(0)).map(([key, value]) => [key?.replace(/:$/, ''), value]))
    const areas = rows(tables.eq(1))
    const totals = areas.find(([label]) => /^Total Area SF/.test(label))
    if (!totals) continue
    // A layout requires an explicit finish flag. Heated area alone is insufficient.
    const finished = /^(?:Dry Wall|Plaster|Paneling|Wood Paneling|Drywall)$/i.test(features['Interior Finish'])
    const [, heated, gross] = totals
    const building = 'layout_' + index
    const layout = {
      ...empty(layoutFields), space_type: 'Building', space_type_index: index,
      building_number: Number(index), built_year: integer(features['Year Built']),
      size_square_feet: integer(gross), total_area_sq_ft: integer(gross), heated_area_sq_ft: integer(heated),
      is_finished: finished, is_exterior: false
    }
    if (finished) await writeEntity('layout', building, layout)
    const structure = {
      ...empty(structureFields), number_of_buildings: buildingCount,
      number_of_stories: integer(features['Unit Stories'])
    }
    if (features['Interior Finish'] === 'Dry Wall') structure.interior_wall_surface_material_primary = 'Drywall'
    if (/^Carpet\b/.test(features['Floor Finish'])) structure.flooring_material_primary = 'Carpet'
    if (/^Stucco\b/.test(features['Exterior Walls'])) structure.exterior_wall_material_primary = 'Stucco'
    if (/^(?:Concrete Slab|Slab On Grade)$/i.test(features['Floor System'])) structure.subfloor_material = 'Concrete Slab'
    if (features['Floor System'] === 'Slab On Grade') structure.foundation_type = 'Slab on Grade'
    if (features['Roof Frame'] === 'Flat') structure.roof_design_type = 'Flat'
    if (features['Roof Cover'] === 'Cement Tile') structure.roof_covering_material = 'Concrete Tile'
    if (features['Roof Cover'] === 'Built Up/Composition') structure.roof_covering_material = 'Built-Up Roof'
    const utility = { ...empty(utilityFields), plumbing_fixture_count: integer(features.Fixtures) }
    if (features.Cooling === 'Heat & Cooling Pkg') utility.hvac_system_configuration = 'PackagedUnit'
    for (const [label, heatedSF, grossSF] of areas) {
      const code = label?.match(/\(([A-Z]+)\)/)?.[1]
      const size = integer(grossSF)
      if (!finished || !size || !code) continue
      if (code === 'BAS' && integer(heatedSF) === size) structure.finished_base_area = size
      if (/^US[FB]$/.test(code) && integer(heatedSF) === size) structure.finished_upper_story_area = size
      const space = { OPF: 'Open Porch', GRF: 'Attached Garage' }[code]
      if (!space || !/\bFinished\b/i.test(label)) continue
      const child = building + '_' + code.toLowerCase()
      await writeEntity('layout', child, {
        ...empty(layoutFields), space_type: space, space_type_index: index + (code === 'OPF' ? '.1' : '.2'),
        building_number: Number(index), size_square_feet: size, total_area_sq_ft: size,
        heated_area_sq_ft: integer(heatedSF), is_finished: true, is_exterior: code === 'OPF'
      }, false)
      await link('layout_has_layout', building, child)
    }
    // Property-level structure and utility links are singular. Use each building
    // layout to keep differing characteristics on multi-building parcels separate.
    for (const [type, data] of [['structure', structure], ['utility', utility]]) {
      const name = type + '_' + index
      if ((!finished && buildingCount !== 1) || !Object.values(data).some(v => v != null)) continue
      await writeEntity(type, name, data, buildingCount === 1)
      if (finished) await link('layout_has_' + type, building, name)
    }
  }
}
