function address(row) {
  const fields = row.Full_Address?.trim().toUpperCase().split(/\s*,\s*/)
  if (!fields || fields.length < 3) throw Error('Missing permit address')
  const zip = fields.pop().match(/^FL\s+(\d{5})(?:-(\d{4}))?$/)
  // Use the appraiser's spelling so the permit and parcel share an address.
  const city = fields.pop().replace(/\./g, '').replace(/^ST CLOUD$/, 'SAINT CLOUD')
  const parts = fields.shift().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const prefix = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const suffixes = {
    ST: 'St', AVE: 'Ave', BLVD: 'Blvd', CT: 'Ct', CIR: 'Cir', RD: 'Rd', DR: 'Dr',
    LN: 'Ln', WAY: 'Way', PKWY: 'Pkwy', PL: 'Pl', HWY: 'Hwy', TRL: 'Trl',
    TER: 'Ter', LOOP: 'Loop', PT: 'Pt', RUN: 'Run', SQ: 'Sq', CV: 'Cv',
  }
  const unit = fields.join(' ').replace(/^(?:#|UNIT |APT |STE )/, '') || null
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix = parts.length > 1 ? suffixes[parts[parts.length - 1]] : null
  if (suffix) parts.pop()
  return {
    street_number: number, street_name: parts.some(s => direction.test(s)) ? null : parts.join(' ') || null,
    street_pre_directional_text: prefix, street_post_directional_text: post,
    street_suffix_type: suffix || null, unit_identifier: unit, route_number: null,
    city_name: city && /^[A-Z '-]+$/.test(city) ? city : null,
    postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null,
    county_name: 'Osceola', state_code: 'FL', country_code: 'US',
  }
}

function permitType(row) {
  const types = {
    Electrical: 'Electrical', Mechanical: 'MechanicalHVAC', Plumbing: 'Plumbing',
    Roofing: 'Roofing', Gas: 'GasInstallation', Fence: 'Fencing', Irrigation: 'LandscapeIrrigation',
    Addition: 'BuildingAddition', Dock: 'DockAndShore', 'Boat Dock': 'DockAndShore',
    Windows: 'ExteriorOpeningsAndFinishes', Doors: 'ExteriorOpeningsAndFinishes',
    'Screen Room': 'ScreenEnclosure', Shutters: 'ShutterAwning', Awning: 'ShutterAwning',
    'Mobile Home': 'MobileHomeRV', RV: 'MobileHomeRV',
  }
  if (types[row.SubType]) return types[row.SubType]
  if (/^Solar\b/.test(row.SubType)) return 'Solar'
  if (/^(Above Ground )?(Pool|Spa|Pool and Spa)$/.test(row.SubType)) return 'PoolSpaInstallation'
  if (row.Permit_For === 'Residential') return 'ResidentialConstruction'
  if (row.Permit_For === 'Commercial') return 'CommercialConstruction'
  return 'GeneralBuilding'
}

function proposedSpace(space_type, index) {
  // Describes the proposed finished residential space, not a completion finding.
  return {
    space_type, space_type_index: String(index), is_finished: true, is_exterior: false,
    flooring_material_type: null, size_square_feet: null, has_windows: null,
    window_design_type: null, window_material_type: null, window_treatment_type: null,
    furnished: null, paint_condition: null, flooring_wear: null, clutter_level: null,
    visible_damage: null, countertop_material: null, cabinet_style: null,
    fixture_finish_quality: null, design_style: null, natural_light_quality: null,
    decor_elements: null, pool_type: null, pool_equipment: null, spa_type: null,
    safety_features: null, view_type: null, lighting_features: null, condition_issues: null,
    pool_condition: null, pool_surface_type: null, pool_water_quality: null,
  }
}

function structure(stories) {
  return {
    number_of_stories: stories,
    architectural_style_type: null, attachment_type: null, exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null, exterior_wall_condition: null,
    exterior_wall_insulation_type: null, flooring_material_primary: null,
    flooring_material_secondary: null, subfloor_material: null, flooring_condition: null,
    interior_wall_structure_material: null, interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null, interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null, interior_wall_condition: null,
    roof_covering_material: null, roof_underlayment_type: null, roof_structure_material: null,
    roof_design_type: null, roof_condition: null, roof_age_years: null, gutters_material: null,
    gutters_condition: null, roof_material_type: null, foundation_type: null,
    foundation_material: null, foundation_waterproofing: null, foundation_condition: null,
    ceiling_structure_material: null, ceiling_surface_material: null, ceiling_insulation_type: null,
    ceiling_height_average: null, ceiling_condition: null, exterior_door_material: null,
    interior_door_material: null, window_frame_material: null, window_glazing_type: null,
    window_operation_type: null, window_screen_material: null, primary_framing_material: null,
    secondary_framing_material: null, structural_damage_indicators: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const result = JSON.parse(await readCapture('permit'))
  if (result.features?.length !== 1) throw Error('Expected one permit')
  const row = result.features[0].attributes
  const request = input.captures.captures.find(c => c.name === 'permit').request
  const where = "Parcel = '" + row.Parcel + "' AND Record_ID = '" + row.Record_ID + "'"
  if (where !== request.multiValueQueryString.where[0]) throw Error('Permit does not match request')
  await writeJson('source_http_request', request)
  await writeJson('parcel', { parcel_identifier: row.Parcel })
  await writeJson('normalized_address', address(row))
  const dwelling = row.Permit_For === 'Residential' && ['Single Family', 'Townhouse'].includes(row.SubType)
    && /\/New_Construction_[AP]_Permits\//.test(request.url)
  await writeJson('property_improvement', {
    permit_number: row.Record_ID,
    application_received_date: new Date(row.File_Date).toISOString().slice(0, 10),
    improvement_type: permitType(row),
    improvement_status: row.Record_Status === 'Issued' ? 'Permitted' : null,
    improvement_action: dwelling ? 'New' : ['New', 'Addition', 'Alteration'].includes(row.SubType) ? row.SubType : null,
    is_disaster_recovery: row.Hurricane_Related === 'Yes' ? true : row.Hurricane_Related === 'No' && !row.Disaster_Name ? false : null,
    completion_date: null, contractor_type: null,
  })
  await writeRelationship({
    type: 'parcel_has_property_improvement', name: 'rel_permit', from: 'parcel', to: 'property_improvement',
  })
  await writeRelationship({
    type: 'property_improvement_has_address', name: 'rel_address', from: 'property_improvement', to: 'normalized_address',
  })
  for (const from of ['property_improvement', 'parcel', 'normalized_address']) {
    await writeRelationship({
      type: from + '_has_source_http_request', name: 'rel_source_' + from,
      from, to: 'source_http_request',
    })
  }
  if (/^https:\/\/aca-prod\.accela\.com\/osceola\/CAP\/CapDetail\.aspx\?/i.test(row.PermitCenterLink)) {
    await writeJson('file', {
      document_type: 'BuildingPermit', name: 'Permit record ' + row.Record_ID, original_url: row.PermitCenterLink,
    })
    await writeRelationship({
      type: 'property_improvement_has_file', name: 'rel_permit_file', from: 'property_improvement', to: 'file',
    })
    await writeRelationship({
      type: 'file_has_source_http_request', name: 'rel_source_file', from: 'file', to: 'source_http_request',
    })
  }
  if (dwelling) {
    async function add(type, name, data, primary = true) {
      await writeJson(name, data)
      if (primary) {
        await writeRelationship({
          type: 'property_improvement_has_' + type, name: 'rel_' + name, from: 'property_improvement', to: name,
        })
      }
      await writeRelationship({
        type: type + '_has_source_http_request', name: 'rel_source_' + name, from: name, to: 'source_http_request',
      })
    }
    const townhouse = row.SubType === 'Townhouse'
    await writeJson('property', {
      parcel_identifier: row.Parcel, property_legal_description_text: null,
      property_type: townhouse ? 'Townhouse' : 'SingleFamily', property_usage_type: 'Residential',
      ...(townhouse ? { structure_form: 'TownhouseRowhouse' } : {}),
      // Townhouse counts can cover the entire block, not the individual parcel.
      ...(!townhouse && row.NumberofUnits === 1 ? { number_of_units: 1 } : {}),
    })
    await writeRelationship({
      type: 'property_has_property_improvement', name: 'rel_property', from: 'property', to: 'property_improvement',
    })
    await writeRelationship({
      type: 'property_has_source_http_request', name: 'rel_source_property', from: 'property', to: 'source_http_request',
    })
    const stories = Number(row.Stories)
    if (Number.isFinite(stories) && stories > 0) await add('structure', 'structure', structure(stories))
    const area = Number(row.TotalSquareFootage)
    const building = proposedSpace('Building', 1)
    const number = /\b(?:BLDG|BUILDING)\s*#\s*(\d+)\b/i.exec(row.Description || '')
    if (number) building.building_number = Number(number[1])
    if (Number.isSafeInteger(area) && area > 0) building.total_area_sq_ft = area
    if (building.total_area_sq_ft || building.building_number) await add('layout', 'layout', building)
    // Only one direct layout link is legal. The targeted permit source identifies each room.
    const baths = Number(row.Bathrooms)
    const validBaths = Number.isInteger(baths * 2) && baths > 0
    const rooms = [
      ['Bedroom', Number(row.Bedrooms)],
      ['Full Bathroom', validBaths ? Math.floor(baths) : 0],
      ['Half Bathroom / Powder Room', validBaths && baths % 1 === 0.5 ? 1 : 0],
    ]
    for (const [type, count] of rooms) {
      if (!Number.isInteger(count) || count < 1 || count > 100) continue
      for (let i = 1; i <= count; i++) {
        const room = proposedSpace(type, i)
        if (building.building_number) room.building_number = building.building_number
        await add('layout', 'layout_' + type.split(' ')[0].toLowerCase() + '_' + i, room, false)
      }
    }
  }
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document',
      from: 'source_http_request', to: input.capture_documents.permit,
    })
  }
}
