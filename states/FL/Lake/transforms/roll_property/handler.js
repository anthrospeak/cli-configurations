const layer = 'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const fields = 'OBJECTID,PARCELNO,PARCEL_ID,CO_NO,ASMNT_YR,FILE_T,S_LEGAL,PHY_ADDR1,PHY_ADDR2,PHY_CITY,PHY_ZIPCD,ALT_KEY,NO_BULDNG,NO_RES_UNT,ACT_YR_BLT,EFF_YR_BLT,LND_VAL,JV,AV_NSD,TV_NSD,TV_SD,LND_SQFOOT,TWN,RNG,SEC,DOR_UC,STATE_PAR_,CENSUS_BK'

function situs(a, legal) {
  const city = a.PHY_CITY?.trim().toUpperCase()
  const zip = String(a.PHY_ZIPCD)
  const tokens = a.PHY_ADDR1.trim().toUpperCase().replace(/#(?=[A-Z0-9])/g, '# ').split(/\s+/)
  const number = tokens.shift()
  if (!/^[1-9]\d*[A-Z]?(?:-\d+)?$/.test(number) || !tokens.length ||
      !city || !/^[A-Z][A-Z .'-]*$/.test(city) || !/^3\d{4}$/.test(zip) || a.PHY_ADDR2?.trim())
    return { reason: 'INVALID_SITUS_ADDRESS' }
  const marker = /^(?:UNIT|APT|APARTMENT|SUITE|STE|#|BLDG|LOT|NO)\.?$/
  const at = tokens.findIndex((t, i) => i > 0 && marker.test(t))
  let unit = at > 0 ? tokens.splice(at).slice(1).join(' ') : null
  if (at > 0 && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))
    return { reason: 'AMBIGUOUS_PROPERTY_UNIT' }
  // Lake sometimes embeds a bare unit number in the street column.
  if (/\b(?:CONDO|CONDOMINIUM)\b/i.test(legal)) {
    const units = [...legal.toUpperCase().matchAll(/\bUNIT\s+(?:NO\.?\s+|#\s*)?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g)]
    if (units.length && !unit && tokens.at(-1) === units[0][1]) unit = tokens.pop()
    if (units.some(m => m[1] !== unit)) return { reason: 'CONFLICTING_PROPERTY_UNIT' }
  }
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Pt Rd Sq St Ter Trl Way Path Run Cv Aly Bnd Xing Lndg Trce Pass Cres Rdg Gln Walk Vw Grv Holw Plz'.split(' ')
  if (!unit && tokens.length > 2 && /^\d+[A-Z]?$/.test(tokens.at(-1)) &&
      suffixes.some(s => s.toUpperCase() === tokens.at(-2)) &&
      !/^(?:STATE|COUNTY|US) (?:ROAD|RD|HIGHWAY|HWY) /.test(tokens.join(' '))) {
    // The 30-character legal field may stop at CONDOMINIUM. Require a
    // single unit, condo use, and a corroborating Lake parcel suffix.
    if (a.DOR_UC !== '004' || a.NO_RES_UNT !== 1 || !/\b(?:CONDO|CONDOMINIUM)\b/i.test(legal) ||
        !/^\d{3}$/.test(tokens.at(-1)) || !a.PARCEL_ID.endsWith('-' + tokens.at(-1) + '00'))
      return { reason: 'AMBIGUOUS_PROPERTY_UNIT' }
    unit = tokens.pop()
  }
  const suffix = suffixes.find(s => tokens.length > 1 && s.toUpperCase() === tokens.at(-1))
  if (suffix) tokens.pop()
  const street = tokens.join(' ')
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) ||
      /\b(?:N|S|W|E|NE|NW|SE|SW|UNKNOWN|UNASSIGNED|TBD|REDACTED|PO BOX|NO ADDRESS|VACANT LAND)\b/.test(street))
    return { reason: 'INVALID_SITUS_ADDRESS' }
  return {
    country_code: 'US', state_code: 'FL', county_name: 'Lake', city_name: city,
    postal_code: zip, plus_four_postal_code: null, street_number: number, street_name: street,
    street_pre_directional_text: pre, street_post_directional_text: post,
    street_suffix_type: suffix || null, unit_identifier: unit, route_number: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const captures = input.captures.captures
  const capture = captures[0]
  if (captures.length !== 1 || capture?.name !== 'roll') return reject('INVALID_ROLL_CAPTURE')
  const a = JSON.parse(await readCapture('roll'))
  const request = capture.request
  const q = request?.multiValueQueryString
  const where = q?.where?.[0]
  const range = /^CO_NO = 45 AND OBJECTID BETWEEN ([1-9]\d*) AND ([1-9]\d*)$/.exec(where)
  const expected = {
    f: 'json', where, outFields: fields, orderByFields: 'OBJECTID ASC',
    resultType: 'standard', resultRecordCount: '10000', returnGeometry: 'false',
  }
  if (!range || request.method !== 'GET' || request.url !== layer ||
      Object.keys(q).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v) ||
      !Number.isSafeInteger(a?.OBJECTID) || a.OBJECTID < Number(range[1]) || a.OBJECTID > Number(range[2]))
    return reject('INVALID_ROLL_REQUEST')
  const columns = fields.split(',')
  if (Object.keys(a).length !== columns.length || !columns.every(k => Object.hasOwn(a, k)) ||
      a.CO_NO !== 45 || a.FILE_T !== 'R' || !Number.isInteger(a.ASMNT_YR) || a.ASMNT_YR < 2026 ||
      !/^C45-/.test(a.STATE_PAR_) || (a.CENSUS_BK?.trim() && !a.CENSUS_BK.startsWith('12069')) ||
      !/^\d{7}$/.test(a.ALT_KEY) || typeof a.PHY_ADDR1 !== 'string' ||
      /CONFIDENTIAL|REDACTED|WITHHELD|PROTECTED|EXEMPT/i.test([a.S_LEGAL, a.PHY_ADDR1, a.PHY_ADDR2, a.PHY_CITY].join(' ')))
    return reject('INVALID_LAKE_ROLL_ROW')
  const parts = /^(\d{2})-(\d{2})-(\d{2})-[A-Z0-9]{4}-[A-Z0-9]{3}-[A-Z0-9]{5}$/.exec(a.PARCEL_ID)
  if (!parts || a.PARCEL_ID !== a.PARCELNO ||
      parts[1] !== String(a.SEC).padStart(2, '0') || parts[2] + 'S' !== a.TWN || parts[3] + 'E' !== a.RNG)
    return reject('CONFLICTING_PARCEL_IDENTIFIER')
  const id = a.PARCEL_ID.replace(/-/g, '')
  if (input.captures.request_identifier !== id || input.parcel?.parcel_identifier !== id)
    return reject('CONFLICTING_PARCEL_IDENTIFIER')
  // S_LEGAL is the state's short description. It often ends mid-word.
  const legal = a.S_LEGAL?.trim() || ''
  const address = situs(a, legal)
  if (address.reason) return reject(address.reason)
  if (![a.JV, a.AV_NSD, a.TV_NSD, a.TV_SD, a.LND_VAL].every(v => Number.isSafeInteger(v) && v >= 0) ||
      a.TV_NSD > a.AV_NSD) return reject('INVALID_ASSESSMENT_AMOUNT')

  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (name, value) => {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
    if (name !== 'property')
      await link('property_has_' + (name === 'normalized_address' ? 'address' : name), 'property', name)
  }
  await writeJson('source_http_request', request)
  if (input.capture_documents?.roll)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.roll)

  const year = v => a.NO_BULDNG === 1 && Number.isInteger(v) && v >= 1700 && v <= a.ASMNT_YR ? v : undefined
  const positive = v => Number.isSafeInteger(v) && v > 0
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: /^(?:--|N\/A|UNKNOWN)?$/i.test(legal) ? null : legal,
    property_type: address.unit_identifier && /\b(?:CONDO|CONDOMINIUM)\b/i.test(legal) ? 'Unit' : 'LandParcel',
    property_structure_built_year: year(a.ACT_YR_BLT),
    property_effective_built_year: year(a.EFF_YR_BLT),
    build_status: positive(a.NO_BULDNG) ? 'Improved' : undefined,
    property_usage_type: /^00[0-9]$/.test(a.DOR_UC) ? 'Residential' : undefined,
    ownership_estate_type: a.DOR_UC === '004' ? 'Condominium' : a.DOR_UC === '005' ? 'Cooperative' : undefined,
    number_of_units: positive(a.NO_RES_UNT) ? a.NO_RES_UNT : undefined,
  })
  await emit('parcel', { parcel_identifier: id })
  await emit('normalized_address', address)
  const lot = legal.match(/\bLOT\s+([A-Z0-9-]+)(?=\s+(?:BLK|BLOCK|PB|OR[B]?)\b|,)/i)
  const block = legal.match(/\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)(?=\s|,)/i)
  await emit('location', {
    section: parts[1], township: parts[2], range: parts[3],
    block: block?.[1] || null, ...(lot ? { lot: lot[1] } : {}),
  })
  await emit('tax', {
    tax_year: a.ASMNT_YR, property_building_amount: null, monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    property_land_amount: a.LND_VAL, property_market_value_amount: a.JV,
    property_assessed_value_amount: a.AV_NSD, property_taxable_value_amount: a.TV_NSD,
    school_taxable_value_amount: a.TV_SD,
  })
  if (positive(a.LND_SQFOOT)) {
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
    lot.lot_area_sqft = a.LND_SQFOOT

    lot.lot_type =
      lot.lot_area_sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
  }
  if (positive(a.NO_BULDNG)) {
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
    structure.number_of_buildings = a.NO_BULDNG
    await emit('structure', structure)
  }
}
