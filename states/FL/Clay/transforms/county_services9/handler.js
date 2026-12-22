const layer =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (typeof id !== 'string' || !/^\d{2}-\d{2}-\d{2}-\d{6}-\d{3}-\d{2}$/.test(id))
    throw invalidSourceRecord;
  return "CO_NO=20 AND PARCEL_ID='" + id + "'"
}
function address(line, extra, city, postal, state = 'FL') {
  const m = upper(line)
    .replace(/\./g, '')
    .match(
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
    )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit) ||
    (m[6] && unit && m[6] !== unit)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    r.CO_NO !== 20 ||
    r.PARCEL_ID !== id ||
    clean(r.PARCELNO) !== id ||
    r.FILE_T !== 'R' ||
    !Number.isInteger(r.ASMNT_YR) ||
    r.ASMNT_YR < 1900
  )
    throw invalidSourceRecord;
  return {
    r,
    site: { ...address(r.PHY_ADDR1, r.PHY_ADDR2, r.PHY_CITY, r.PHY_ZIPCD), county_name: 'Clay' },
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('roll')),
    id = data.features?.[0]?.attributes?.PARCEL_ID
  const request = input.captures.captures[0]?.request,
    q = request?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    input.captures.captures[0].name !== 'roll' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    Object.keys(q || {}).length !== 4 ||
    Object.entries({ where: where(id), outFields: '*', returnGeometry: 'false', f: 'json' }).some(
      ([k, v]) => q[k]?.length !== 1 || q[k][0] !== v,
    )
  )
    throw invalidSourceRecord;
  const { r, site } = record(data, id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.roll,
  )
  await emit('normalized_address', site)
  const legal = clean(r.S_LEGAL) || null
  const home = r.DOR_UC === '001',
    mobile = r.DOR_UC === '002'
  const built =
    Number.isInteger(r.ACT_YR_BLT) && r.ACT_YR_BLT >= 1700 && r.ACT_YR_BLT <= r.ASMNT_YR
      ? r.ACT_YR_BLT
      : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: home ? 'SingleFamily' : mobile ? 'MobileHome' : 'LandParcel',
    property_legal_description_text: legal,
    property_usage_type: home || mobile ? 'Residential' : undefined,
    property_structure_built_year: built,
    structure_form: mobile ? 'MobileHome' : undefined,
    number_of_units: r.NO_RES_UNT > 0 ? r.NO_RES_UNT : undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: clean(r.TWN) || null,
    range: clean(r.RNG) || null,
    section: clean(r.SEC) || null,
    lot: /^(?:LT|LOT) ([A-Z0-9]+) (?!(?:&|AND|THRU|TO|,|-))/i.exec(legal || '')?.[1] || null,
    block: /\b(?:BLK|BLOCK) ([A-Z0-9]+)\b/i.exec(legal || '')?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Clay assessment roll ' + r.ASMNT_YR + ' ' + id,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (r.LND_SQFOOT > 0) {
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
    lot.lot_area_sqft = r.LND_SQFOOT

    lot.lot_type =
      lot.lot_area_sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const owner = clean(r.OWN_NAME)
  let kind, party
  if (/\b(?:LLC|INC|CORP|LTD|LP|ASSOCIATION|BANK|CORPORATION)\.?$/i.test(owner)) {
    kind = 'company'
    party = { name: owner, sunbiz_document_number: null }
  } else if (
    owner.length < 30 &&
    /^[A-Z][a-z'-]+ [A-Z][a-z'-]+(?: [A-Z][a-z]*)?$/.test(owner) &&
    !/\b(?:Secretary|Estate|Trust|Trustee|Heirs|County|State|City|Bank|Church)\b/i.test(owner)
  ) {
    const [last_name, first_name, middle_name] = owner.split(' ')
    kind = 'person'
    party = {
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
      last_name,
      first_name,
      middle_name: middle_name || null,
    }
  }
  if (party) {
    await emit(kind, party)
    await link(kind + '_has_property', kind, 'property')

    if (
      /^(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])$/.test(
        upper(r.OWN_STATE),
      ) &&
      (!clean(r.OWN_STATE_) || upper(r.OWN_STATE_) === upper(r.OWN_STATE))
    ) {
      let mail
      try {
        mail = address(r.OWN_ADDR1, r.OWN_ADDR2, r.OWN_CITY, r.OWN_ZIPCD, upper(r.OWN_STATE))
      } catch {
        /* Unsupported mailing address, never use for site */
      }
      if (mail) {
        await emit('normalized_address', mail, 'normalized_address_mail')
        await link(kind + '_has_mailing_address', kind, 'normalized_address_mail')
      }
    }
  }
  if (r.NO_BULDNG > 0) {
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
    structure.number_of_buildings = r.NO_BULDNG
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const amounts = [r.JV, r.AV_NSD, r.TV_NSD, r.LND_VAL, r.TV_SD, r.AV_SD]
  if (amounts.some((x) => !Number.isFinite(x) || x < 0) || r.TV_NSD > r.AV_NSD || r.TV_SD > r.AV_SD)
    throw Error('Missing or contradictory assessments')
  await emit('tax', {
    tax_year: r.ASMNT_YR,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_assessed_value_amount: r.AV_NSD,
    property_taxable_value_amount: r.TV_NSD,
    property_land_amount: r.LND_VAL,
    property_market_value_amount: r.JV,
    school_taxable_value_amount: r.TV_SD,
  })
  await link('property_has_tax', 'property', 'tax')
  const seen = new Set()
  for (const i of [1, 2]) {
    const price = r['SALE_PRC' + i],
      year = r['SALE_YR' + i],
      mo = clean(r['SALE_MO' + i]),
      book = clean(r['OR_BOOK' + i]),
      page = clean(r['OR_PAGE' + i]),
      instrument = clean(r['CLERK_NO' + i])
    if (!price && !year && !mo && !book && !page && !instrument) continue
    if (
      clean(r['M_PAR_SAL' + i]) ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isInteger(year) ||
      year < 1800 ||
      year > r.ASMNT_YR ||
      !/^(0[1-9]|1[0-2])$/.test(mo) ||
      !(instrument || (book && page))
    )
      throw invalidSourceRecord;
    const key = instrument || book + '/' + page
    if (seen.has(key)) throw Error('Duplicate recorded sale')
    const name = 'sales_history_' + i,
      deed = 'deed_' + i
    // The roll supplies a month only. Never synthesize a transfer day.
    await emit('sales_history', { ownership_transfer_date: null, purchase_price_amount: price }, name)
    if (!seen.size) await link('property_has_sales_history', 'property', name)
    await emit(
      'deed',
      { book: book || undefined, page: page || undefined, instrument_number: instrument || undefined },
      deed,
    )
    await link('sales_history_has_deed', name, deed)
    await link('deed_has_file', deed, 'file')
    seen.add(key)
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
