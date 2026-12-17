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
  await writeJson('property_improvement', {
    permit_number: row.Record_ID,
    application_received_date: new Date(row.File_Date).toISOString().slice(0, 10),
    improvement_type: permitType(row),
    improvement_status: row.Record_Status === 'Issued' ? 'Permitted' : null,
    improvement_action: ['New', 'Addition', 'Alteration'].includes(row.SubType) ? row.SubType : null,
    is_disaster_recovery: row.Hurricane_Related === 'Yes' ? true : null,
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
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document',
      from: 'source_http_request', to: input.capture_documents.permit,
    })
  }
}
