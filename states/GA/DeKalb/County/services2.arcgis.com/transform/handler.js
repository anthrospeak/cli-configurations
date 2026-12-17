const suffixes = {
  Road: 'Rd',
  Street: 'St',
  Court: 'Ct',
  Avenue: 'Ave',
  Circle: 'Cir',
  Drive: 'Dr',
  Boulevard: 'Blvd',
  Lane: 'Ln',
  Trail: 'Trl',
  Way: 'Way',
  Place: 'Pl',
  Terrace: 'Ter',
  Parkway: 'Pkwy',
  Highway: 'Hwy',
  Cove: 'Cv',
  Point: 'Pt',
  Bend: 'Bnd',
  Trace: 'Trce',
  Pass: 'Pass',
  Walk: 'Walk',
  Path: 'Path',
  Run: 'Run',
  Crossing: 'Xing',
  Square: 'Sq',
  Loop: 'Loop',
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function street(number, line, city, state, zip, plus) {
  const words = clean(line).split(' ')
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix = Object.entries(suffixes).find(([a, b]) => [clean(a), clean(b)].includes(words.at(-1)))
  if (!suffix || !number || !city || !/^\d{5}$/.test(zip))
    throw Error('Incomplete address or unsupported suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  if (!words.length || words.some(dir) || words.some((w) => /^(UNIT|APT|STE|SUITE|#)/.test(w)))
    throw Error('Ambiguous street or unit')
  return {
    street_number: String(number),
    street_name: words.join(' '),
    street_suffix_type: suffix[1],
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    city_name: clean(city),
    state_code: clean(state),
    country_code: 'US',
    postal_code: String(zip),
    plus_four_postal_code: /^\d{4}$/.test(plus) ? String(plus) : null,
    unit_identifier: null,
    route_number: null,
  }
}
function situs(a) {
  if (
    clean(a.UNIT_NO) ||
    clean(a.UNIT_TYPE) ||
    a.STATE !== 'GA' ||
    clean(a.SITEADDRESS).replace(/,/g, '') !==
      clean([a.ADDRESS_NUMBER, a.FULL_STREET_NAME, a.CITY, 'GA', a.ZIP].join(' '))
  )
    throw Error('Situs conflict or unsupported unit')
  return {
    ...street(a.ADDRESS_NUMBER, a.FULL_STREET_NAME, a.CITY, a.STATE, a.ZIP, a.ZIP_EXTENSION),
    county_name: 'DeKalb',
  }
}
function party(value, lastFirst = false) {
  const s = clean(value).replace(/\*$/, '')
  if (!s || s === 'OWNER AS CONTRACTOR') return
  if (
    /\b(LLC|L\.L\.C\.?|INC|CORP|LTD|CO|COMPANY|CORPORATION|BANK|ASSOCIATES|ENTERPRISES|PLUMBING|TRUST|LP)\b/.test(
      s,
    )
  )
    return ['company', { name: value.trim().replace(/\*$/, ''), sunbiz_document_number: null }]
  if (!/^[A-Z'-]+(?: [A-Z'-]+\.?){1,2}$/.test(s) || /\b(AND|OR|ET AL|JR|SR|II|III)\b/.test(s)) return
  const parts = s
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .split(' ')
  const last = lastFirst ? parts.shift() : parts.pop()
  return [
    'person',
    {
      first_name: parts.shift(),
      last_name: last,
      middle_name: parts.join(' ') || null,
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, source) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  for (const c of input.captures.captures) {
    const key = c.name.startsWith('issue-') ? 'issue' : c.name
    if (requests[key]) throw Error('Duplicate source')
    requests[key] = c.request
    await writeJson('source_http_request_' + key, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', 'source_http_request_' + key, doc)
  }
  const id = /^PARCELID='(\d\d \d{3} \d\d \d{3})'$/.exec(
    requests.situs.multiValueQueryString.where[0],
  )?.[1]
  if (!id) throw Error('Missing parcel filter')
  async function rows(key, field) {
    const data = JSON.parse(await readCapture(key))
    if (
      !Array.isArray(data.features) ||
      data.error ||
      data.exceededTransferLimit ||
      data.features.some((f) => f.attributes[field] !== id) ||
      requests[key].multiValueQueryString.where[0] !== field + "='" + id + "'"
    )
      throw Error('Incomplete or conflicting ' + key)
    return data.features.map((f) => f.attributes)
  }
  const [a, ...others] = await rows('situs', 'PARCELID')
  if (!a || others.length) throw Error('Expected one DeKalb parcel')
  const address = situs(a)
  await entity('normalized_address', 'normalized_address', address, 'situs')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: a.PRPRTYDSCRP || null,
    subdivision: a.CNVYNAME || null,
    zoning: a.ZONING || null,
  }
  if (/^R\d/.test(a.CLASSDSCRP)) property.property_usage_type = 'Residential'
  if (/^[12]\d{3}$/.test(a.RESYRBLT)) property.property_structure_built_year = String(a.RESYRBLT)
  await entity('property', 'property', property, 'situs')
  await link('property_has_address', 'property', 'normalized_address')
  await entity(
    'location',
    'location',
    {
      latitude: a.Lat,
      longitude: a.Longitude,
      block: a.LEGAL_BLOCK_NUMBER || null,
      lot: a.LEGAL_LOT_NUMBER?.replace(/^LOT\s+/i, '') || null,
      township: null,
      range: null,
      section: null,
    },
    'situs',
  )
  await link('property_has_location', 'property', 'location')
  async function file(key, label) {
    const req = requests[key]
    const url =
      req.url +
      '?' +
      Object.entries(req.multiValueQueryString)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/[*]/g, '%2A'))
        .join('&')
    await entity('file', 'file_' + key, { name: 'DeKalb County ' + label, original_url: url }, key)
    await link('property_has_file', 'property', 'file_' + key)
  }

  for (let year = 2021; year <= 2025; year++) {
    const key = 'roll' + year
    const [r, ...more] = await rows(key, 'ParcelID')
    if (!r) continue
    if (more.length || String(r.TAXYR) !== String(year)) throw Error('Ambiguous tax year')
    const value = {
      tax_year: year,
      property_building_amount: r.BLDG_VALUE ?? null,
      property_land_amount: r.LAND_VALUE ?? null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (r.ASSESSED_VALUE != null) value.property_assessed_value_amount = r.ASSESSED_VALUE
    if (r.APPRAISED_VALUE != null) value.property_market_value_amount = r.APPRAISED_VALUE
    const name = 'tax_' + year
    await entity('tax', name, value, key)
    await link('property_has_tax', 'property', name)
    await file(key, year + ' assessment roll')
  }
  const sales = (await rows('sales', 'PARID')).sort(
    (a, b) => b.SALEDT - a.SALEDT || b.SALEKEY - a.SALEKEY,
  )
  if (sales.length) await file('sales', 'Tyler sales register')
  for (const [index, s] of sales.entries()) {
    if (!s.SALEDT) throw Error('No transfer date')
    const name = 'sales_history_' + index
    const transfer = { ownership_transfer_date: new Date(s.SALEDT).toISOString().slice(0, 10) }
    if (s.NOPAR === 1 && s.PRICE != null) transfer.purchase_price_amount = s.PRICE
    await entity('sales_history', name, transfer, 'sales')
    await link('property_has_sales_history', 'property', name)
    if (s.BOOK && s.PAGE) {
      const deed = { book: String(s.BOOK), page: String(s.PAGE) }
      const kind = { WD: 'Warranty Deed', QC: 'Quitclaim Deed' }[s.INSTRTYP]
      if (kind) deed.deed_type = kind
      await entity('deed', 'deed_' + index, deed, 'sales')
      await link('sales_history_has_deed', name, 'deed_' + index)
      await link('deed_has_file', 'deed_' + index, 'file_sales')
    }
    for (const key of ['OLDOWN', 'OLDOWN2', 'OWN1', 'OWN2']) {
      const part = party(s[key], true)
      if (!part) continue
      const [type, data] = part
      const ref = type + '_sale_' + index + '_' + key.toLowerCase()
      await entity(type, ref, data, 'sales')
      await link('sales_history_has_' + type, name, ref)
    }
  }
  const permits = (await rows('permits', 'Parcel_ID')).sort(
    (a, b) => b.Issue_Date - a.Issue_Date || b.APNO - a.APNO,
  )
  const expected = clean(
    [
      address.street_number,
      address.street_pre_directional_text,
      address.street_name,
      address.street_suffix_type,
      address.street_post_directional_text,
      address.city_name,
      'GA',
      address.postal_code,
    ]
      .filter(Boolean)
      .join(' '),
  )
  const seen = new Set()
  for (const [i, r] of permits.entries()) {
    for (const loc of [r.Address, r.Site_Property].filter(Boolean)) {
      const line = clean(loc).replace(/,/g, '').replace(/-$/, '')
      if (line !== expected && line !== clean(a.SITEADDRESS).replace(/,/g, ''))
        throw Error('Permit situs or unit mismatch')
    }
    if (!r.Address || !r.APNO || seen.has(r.APNO)) throw Error('Ambiguous permit')
    seen.add(r.APNO)
    const action = {
      'D-REP': 'Repair',
      'D-ADD': 'Addition',
      'D-DEM': 'Remove',
      'D-ALT': 'Alteration',
      'D-NEW': 'New',
    }[r.Work_Type]
    const trade = { 'D-ELEC': 'Electrical', 'D-HVAC': 'MechanicalHVAC', 'D-PLUMB': 'Plumbing' }[
      r.Ap_Type
    ]
    const kind =
      trade ||
      {
        Remove: 'Demolition',
        Addition: 'BuildingAddition',
        New: r.Property_Type === 'Residential' ? 'ResidentialConstruction' : null,
      }[action] ||
      'GeneralBuilding'
    const owner = r.Contr_Name === 'OWNER AS CONTRACTOR'
    const name = 'property_improvement_' + i
    await entity(
      'property_improvement',
      name,
      {
        permit_number: String(r.APNO),
        permit_issue_date: r.Issue_Date ? new Date(r.Issue_Date).toISOString().slice(0, 10) : null,
        improvement_type: kind,
        improvement_action: action || null,
        improvement_status:
          {
            Complete: 'Completed',
            Inspections: 'InProgress',
            'Issue Permit': 'Permitted',
            Cancelled: 'Cancelled',
          }[r.Application_Milestone] || null,
        completion_date: null,
        contractor_type: null,
        is_owner_builder: owner ? true : null,
      },
      'permits',
    )
    await link('property_has_property_improvement', 'property', name)
  }
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'situs')
  await link('property_has_parcel', 'property', 'parcel')
  if (a.ACREAGE > 0 || Number(a.STATEDAREA) > 0) {
    await entity(
      'lot',
      'lot',
      {
        lot_type: null,
        lot_length_feet: a.DEPTH || null,
        lot_width_feet: null,
        lot_area_sqft:
          /^\d+$/.test(a.STATEDAREA) && Number(a.STATEDAREA) > 0 ? Number(a.STATEDAREA) : null,
        lot_size_acre: a.ACREAGE || null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      'situs',
    )
    await link('property_has_lot', 'property', 'lot')
  }
  let mail
  const postal = /^(\d+) (.+)$/.exec(clean(a.PSTLADDRESS))
  if (postal && a.PSTLSTATE && a.PSTLCITY && a.PSTLZIP5) {
    try {
      mail = street(postal[1], postal[2], a.PSTLCITY, a.PSTLSTATE, a.PSTLZIP5, a.PSTLZIP4)
    } catch {
      /* Unparsed postal addresses remain in the parcel capture. */
    }
  }
  if (mail) await entity('normalized_address', 'normalized_address_mail', mail, 'situs')
  for (const key of ['OWNERNME1', 'OWNERNME2']) {
    const part = party(a[key], true)
    if (!part) continue
    const [type, data] = part
    const name = type + '_' + key.toLowerCase()
    await entity(type, name, data, 'situs')
    await link(type + '_has_property', name, 'property')
    if (mail) await link(type + '_has_mailing_address', name, 'normalized_address_mail')
  }
  // Use the recorded building type. Permit work areas are not dwelling floor areas.
  const detached = permits.findIndex(
    (p) => p.Structure_Type === 'Single Family Detached' && p.Work_Type !== 'D-DEM',
  )
  if (detached >= 0) {
    await entity(
      'structure',
      'structure',
      {
        architectural_style_type: null,
        attachment_type: 'Detached',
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
      'permits',
    )
    await link('property_has_structure', 'property', 'structure')
  }
}
