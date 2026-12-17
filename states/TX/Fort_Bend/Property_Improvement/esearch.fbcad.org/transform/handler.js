import * as cheerio from 'cheerio'

const tidy = s => s.replace(/\s+/g, ' ').trim()
const numeric = s => {
  const value = (s || '').replace(/[$,]/g, '')
  return /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null
}
const blanks = names => Object.fromEntries(names.split(' ').map(k => [k, null]))

function addressOf(raw) {
  const line = tidy(raw).toUpperCase()
  const match = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?(.+?) (DR|BLVD|LN|ST|RD|CT|WAY|CIR|TRL|PKWY|PL|AVE|TER|PASS|LOOP|PARK|CV|XING|RUN|SQ|BND|PT|PATH|GROVE|VW|GLN|TRCE|HWY|WALK|COVE|BAY|FALLS|RIDGE|CRK)(?: ([NS][EW]?|[EW]))?(?: (?:#|APT |UNIT |STE )([A-Z0-9-]+))?, ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/.exec(line)
  if (!match || /\b(?:APT|UNIT|STE)\b|#/.test(match[3])) throw Error('Unhandled Fort Bend situs or unit')
  const [, number, pre, street, suffix, post, unit, city, zip, plus] = match
  const abbr = ({ GROVE: 'GRV', COVE: 'CV', FALLS: 'FLS', RIDGE: 'RDG' })[suffix] || suffix
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Fort Bend', city_name: city,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_post_directional_text: post || null, street_suffix_type: abbr[0] + abbr.slice(1).toLowerCase(),
    postal_code: zip, plus_four_postal_code: plus || null, unit_identifier: unit || null, route_number: null,
  }
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('appraisal'))
  const field = key => tidy($('[id$="_View_td' + key + '"]').text())
  const cells = row => $(row).children('td').toArray().map(td => tidy($(td).text()))
  const rows = key => $('[id$="_View_' + key + '"] tr').toArray().map(cells).filter(r => r.length)
  const id = field('PropertyID')
  const url = 'https://esearch.fbcad.org/Property-Detail/PropertyQuickRefID/' + id
  const request = input.captures.captures.find(c => c.name === 'appraisal').request
  if (!/^R\d+$/.test(id) || request.url !== url) throw Error('CAD request and returned parcel disagree')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  async function source(capture, name, req) {
    await writeJson(name, req)
    const doc = input.capture_documents?.[capture]
    if (doc) await link('source_http_request_has_source_document', name, doc)
  }
  await source('appraisal', 'source_http_request', request)
  async function entity(type, value, name = type, ref = 'source_http_request') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, ref)
    return name
  }
  const situs = addressOf(field('PropertyAddress'))
  await entity('normalized_address', situs)
  const legal = field('GILegalDescription')
  const lot = legal.match(/\bLOT\s+([\w-]+)/i)?.[1] || null
  const block = legal.match(/\bBLOCK\s+([\w-]+)/i)?.[1] || null
  const segments = []
  $('[id^=tblSegments] td.segmentTableColumn1').each((_, td) => {
    const row = $(td).parent()
    const [record, type, year, area] = cells(row)
    const info = {}
    row.next('.detailsRow').find('.segmentDetailFieldLabel').each((_, label) => {
      info[tidy($(label).text()).split(' (')[0]] = tidy($(label).next().text())
    })
    segments.push({ record, type, year: numeric(year), area: numeric(area), info,
      building: 1 + Number($(td).closest('[id^=tblSegments]').attr('id').slice(11)) })
  })
  const main = segments.find(s => s.type === 'Main Area')
  const state = tidy($('.improvementTable').first().text())
  const town = /Townhome/i.test(main?.info.Class || '')
  const single = /A1\s*-\s*Residential Single Family Houses/i.test(state)
  const prop = {
    parcel_identifier: id, property_legal_description_text: legal,
    property_type: town ? 'Townhouse' : single ? 'SingleFamily' : main ? 'Building' : 'LandParcel',
    property_structure_built_year: main?.year || null,
    subdivision: /,\s*BLOCK\b/i.test(legal) ? legal.split(/,\s*BLOCK\b/i)[0] : null,
  }
  if (main) prop.build_status = 'Improved'
  if (single || town || /Residential/.test(field('GIPropertyType'))) prop.property_usage_type = 'Residential'
  if (town) prop.structure_form = 'TownhouseRowhouse'
  await entity('property', prop)
  if (!main?.area || !main.year || !single) throw Error('Need a dated residential CAD main area')
  await entity('parcel', { parcel_identifier: id })

  // CAD records construction segments. "No Value Opening" represents a
  // void, not a floor. Never include garage/porch area in the main area.
  const layouts = []
  async function layout(type, building, area, year, living, exterior) {
    const n = layouts.length + 1
    const data = {
      ...blanks('space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality'), space_type: type, space_type_index: String(n), building_number: building,
      built_year: year, size_square_feet: area, is_exterior: exterior, is_finished: living,
    }
    layouts.push(await entity('layout', data, 'layout_' + n))
  }
  const types = {
    'Main Area': 'First Floor', 'Main Area 2nd Story': 'Second Floor', 'Additional MA': 'Living Area',
    'Main Area 3rd Story': 'Third Floor', 'Attached Garage': 'Attached Garage',
    'Detached Garage': 'Detached Garage', 'Open Porch': 'Open Porch', 'Enclosed Porch': 'Enclosed Porch',
    'Patio concrete slab': 'Patio', 'Residential Storage': 'Storage Room', 'Carport': 'Carport',
  }
  const header = cells($('.improvementTable').first().find('tr').last()[0])
  const total = numeric(header[4]?.split(' ')[0])
  if (!total) throw Error('Missing CAD total main area')
  await layout('Building', main.building, total, main.year, true, false)
  for (const s of segments) {
    const type = types[s.type]
    if (!type) continue
    // Finished means part of assessed residential main area. The district
    // does not describe the finish quality of garage or accessory areas.
    const habitable = /^(Main Area|Additional MA)/.test(s.type)
    await layout(type, s.building, s.area, s.year, habitable, /Porch|Patio|Carport/.test(type))
    const baths = (s.info.Baths || '').split(',').map(x => numeric(x.trim()))
    const rooms = ['Bedroom', 'Full Bathroom', 'Half Bathroom / Powder Room', 'Three-Quarter Bathroom']
    for (const [index, count] of [numeric(s.info.Bedrooms), ...baths].entries()) {
      if (!Number.isInteger(count) || count < 1 || count > 100) continue
      for (let n = 0; n < count; n++) await layout(rooms[index], s.building, null, null, true, false)
    }
  }
  const structure = { ...blanks('architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'), finished_base_area: main.area }
  const stories = main.info.Class?.match(/(\d+(?:\.\d+)?) Story/i)?.[1]
  if (stories) structure.number_of_stories = Number(stories)
  if (main.info.Foundation === 'CS (Concrete Slab)') structure.foundation_type = 'Slab on Grade'
  if (main.info['Ext. Finish'] === 'BV') structure.exterior_wall_material_primary = 'Brick'
  const upper = segments.filter(s => s.building === main.building && /^Main Area [23]/.test(s.type))
  if (upper.length && upper.every(s => s.area)) structure.finished_upper_story_area = upper.reduce((n, s) => n + s.area, 0)
  await entity('structure', structure)
  const central = main.info['Heat and AC'] === 'CHA'
  if (central) await entity('utility', {
    ...blanks('cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues'), heating_system_type: 'Central', cooling_system_type: 'CentralAir',
  })
  // One assessor improvement with a building layout, not a building permit.
  // The direct layout relationship is singular, so additional segment and
  // room layouts retain the same source and building number.
  await entity('property_improvement', {
    improvement_type: 'ResidentialConstruction', improvement_status: null, completion_date: null, contractor_type: null,
  })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_layout', 'property_improvement', layouts[0])
  await link('property_improvement_has_structure', 'property_improvement', 'structure')
  if (central) await link('property_improvement_has_utility', 'property_improvement', 'utility')
}
