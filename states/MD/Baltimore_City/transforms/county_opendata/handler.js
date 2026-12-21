const url = 'https://opendata.maryland.gov/resource/3x3p-xk2v.json'
const key = 'account_id_mdp_field_acctid'
// County, ward, section, five-character block (including its suffix space), lot.
function checkReference(link, id) {
  if (!link) return
  const parts = ['County', 'Ward', 'Section', 'Block', 'Lot'].map((key, i) => {
    const fields = link.split(/[?&]/).filter((v) => v.startsWith(key + '='))
    if (fields.length !== 1) throw Error('Missing or duplicate SDAT reference component')
    const value = decodeURIComponent(fields[0].slice(key.length + 1).replaceAll('+', ' '))
    if (value.length !== [2, 2, 2, 5, 3][i]) throw Error('Invalid SDAT reference width')
    return value
  })
  if (parts.join('') !== id) throw invalidSourceRecord;
}
function checkBlock(id, section, block, lot) {
  const norm = (v) =>
    String(v ?? '')
      .trim()
      .replace(/^0+(?=.)/, '')
  if (
    norm(section) !== norm(id.slice(4, 6)) ||
    norm(block) !== norm(id.slice(6, 11)) ||
    norm(lot) !== norm(id.slice(11))
  )
    throw invalidSourceRecord;
}
const valid = (id) => typeof id === 'string' && /^03\d{8}[ A-Z0-9][A-Z0-9]{3}$/.test(id)

function account(rows, id) {
  if (!valid(id) || !Array.isArray(rows) || rows.length !== 1)
    throw invalidSourceRecord;
  const row = rows[0]
  if (!row || typeof row !== 'object') throw invalidSourceRecord;
  if (
    row[key] !== id ||
    row.jurisdiction_code_mdp_field_jurscode !== 'BACI' ||
    row.county_name_mdp_field_cntyname !== 'Baltimore City' ||
    row.record_key_county_code_sdat_field_1 !== '03' ||
    row.record_key_district_ward_sdat_field_2 !== id.slice(2, 4) ||
    row.record_key_account_number_sdat_field_3 !== id.slice(4) ||
    row.record_deletion_date_yyyy_mm_dd_sdat_field_398 !== '0000.00.00'
  )
    throw invalidSourceRecord;
  checkBlock(
    id,
    row.section_mdp_field_section_sdat_field_39,
    row.block_mdp_field_block_sdat_field_40,
    row.lot_mdp_field_lot_sdat_field_41,
  )
  checkReference(row.real_property_search_link?.url, id)
  const finder = row.finder_online_link?.url
  if (finder && !finder.includes('ACCTID%3D%27' + encodeURIComponent(id) + '%27'))
    throw invalidSourceRecord;
  return row
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
const placeholders =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|NONE|NOT ASSIGNED|NOT AVAILABLE|NO STREET|NO SITUS|NOT APPLICABLE|TBA|UNADDRESSED|NULL|N\/A|NO ADDRESS|UNAVAILABLE|P\.? ?O\.? BOX|VACANT|TEMPORARY|PENDING|UNDETERMINED|TO BE DETERMINED|NO NAME|UNDEFINED|NA|UNK)\b/
const suffixes =
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'.split(
    ' ',
  )
const longTypes = {
  ROAD: 'RD',
  AVENUE: 'AVE',
  DRIVE: 'DR',
  CIRCLE: 'CIR',
  TERRACE: 'TER',
  LANE: 'LN',
  STREET: 'ST',
  BOULEVARD: 'BLVD',
  COURT: 'CT',
  HIGHWAY: 'HWY',
  PLACE: 'PL',
  PARKWAY: 'PKWY',
  SQUARE: 'SQ',
  TRAIL: 'TRL',
  CROSSING: 'XING',
}

function address(number, pre, street, type, post, unit, city, zip, plus) {
  const suffix = suffixes.find((s) => s.toUpperCase() === (longTypes[type] || type))
  if (
    !/^[1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?$/.test(number) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    street.split(' ').some((w) => direction.test(w)) ||
    /^(?:ZZZ+|XX+)$/.test(street) ||
    placeholders.test([street, city, unit].join(' ')) ||
    (type && !suffix) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    /^(?:ZZZ+|XX+)$/.test(city) ||
    !/^212\d\d$/.test(zip) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit && (!/^[A-Z0-9]+(?:[-./ ][A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    county_name: 'Baltimore city',
    state_code: 'MD',
    country_code: 'US',
  }
}

const blank = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]))
const structureKeys = [
  'architectural_style_type attachment_type exterior_wall_material_primary',
  'exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type',
  'flooring_material_primary flooring_material_secondary subfloor_material flooring_condition',
  'interior_wall_structure_material interior_wall_surface_material_primary',
  'interior_wall_surface_material_secondary interior_wall_finish_primary',
  'interior_wall_finish_secondary interior_wall_condition roof_covering_material',
  'roof_underlayment_type roof_structure_material roof_design_type roof_condition',
  'roof_age_years gutters_material gutters_condition roof_material_type foundation_type',
  'foundation_material foundation_waterproofing foundation_condition',
  'ceiling_structure_material ceiling_surface_material ceiling_insulation_type',
  'ceiling_height_average ceiling_condition exterior_door_material interior_door_material',
  'window_frame_material window_glazing_type window_operation_type window_screen_material',
  'primary_framing_material secondary_framing_material structural_damage_indicators',
].join(' ')
const utilityKeys = [
  'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type',
  'plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity',
  'electrical_wiring_type hvac_condensing_unit_present',
  'electrical_wiring_type_other_description solar_panel_type',
  'solar_panel_type_other_description smart_home_features',
  'smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
].join(' ')
const lotKeys = [
  'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view',
  'fencing_type fence_height fence_length driveway_material driveway_condition',
  'lot_condition_issues',
].join(' ')

// SDAT field numbers are stable across the different sales segment headings.
function fields(row) {
  const result = {}
  for (const [k, value] of Object.entries(row)) {
    const n = /_sdat_field_(\d+)$/.exec(k)?.[1]
    if (!n) continue
    if (Object.hasOwn(result, n)) throw Error('Duplicate SDAT field ' + n)
    result[n] = String(value ?? '').trim()
  }
  return result
}

function premise(row, f) {
  // The MDP display address can come from owner mail. Only SDAT premise fields supply facts.
  const number = clean(f[20]).replace(/^0+/, '') + clean(f[21])
  const [pre, street, type, city, zip, plus, unit] = [22, 23, 24, 25, 26, 27, 28].map((i) =>
    clean(f[i]),
  )
  const secondary = clean(row.mdp_street_address_units_mdp_field_strtunt).replace(
    /^(?:(?:UNIT|STE|APT|SUITE) +|# *)/,
    '',
  )
  const legal = [f[17], f[18], f[19]].map(clean).join(' ')
  for (const match of legal.matchAll(/(?:^| )(?:UNIT|U|APT|STE|SUITE) +#?([A-Z0-9-]+)\b/g)) {
    if (match[1] !== unit) throw invalidSourceRecord;
  }
  const line = [number, pre, street, type].filter(Boolean).join(' ')
  const mdp = clean(row.mdp_street_address_mdp_field_address).replace(/^0+/, '')
  const cityCheck = clean(row.mdp_street_address_city_mdp_field_city)
  const zipCheck = clean(row.mdp_street_address_zip_code_mdp_field_zipcode)
  if (
    !/^\d+$/.test(f[20]) ||
    !Number(f[20]) ||
    /^(?:UNIT|STE|APT|SUITE)$/.test(unit) ||
    (mdp &&
      mdp !== line &&
      !(
        unit && [line + ' UNIT ' + unit, line + ' #' + unit, line + ' APT ' + unit].includes(mdp)
      )) ||
    (cityCheck && cityCheck !== city) ||
    (zipCheck && zipCheck !== zip) ||
    (clean(row.mdp_street_address_units_mdp_field_strtunt) && (!secondary || secondary !== unit)) ||
    (!unit &&
      (row.mdp_street_address_type_code_mdp_field_resityp === 'CN' ||
        /Condominium/i.test(f[50]))) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(street)
  )
    throw invalidSourceRecord;
  return address(number, pre, street, type, '', unit, city, zip, plus)
}

function amount(value) {
  if (!value) return null
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(+value))
    throw Error('Invalid numeric SDAT value')
  return Number(value)
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const query = request?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'assessment' ||
    request.url !== url ||
    request.method !== 'GET' ||
    Object.keys(query || {}).join() !== key ||
    query[key].length !== 1
  )
    throw invalidSourceRecord;
  const row = account(JSON.parse(await readCapture('assessment')), query[key][0])
  const id = row[key]
  const f = fields(row)
  const site = premise(row, f)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.assessment,
  )
  const condo = /Condominium/i.test(f[50])
  const use = /^(Residential|Town House|Commercial|Industrial|Agricultural)\b/.exec(f[50])?.[1]
  const built =
    /^[12]\d{3}$/.test(f[235]) && +f[235] <= new Date().getUTCFullYear() ? +f[235] : undefined
  const townhouse = use === 'Town House' || /^STRY TH /.test(f[264])
  await emit('property', {
    parcel_identifier: id,
    property_type: condo ? 'Unit' : 'LandParcel',
    ownership_estate_type: condo ? 'Condominium' : undefined,
    property_legal_description_text: [f[17], f[18], f[19]].filter(Boolean).join(' ') || null,
    subdivision: /^0+$/.test(f[37]) ? undefined : f[37],
    zoning: f[45] || undefined,
    property_usage_type: /^JUR Public School/.test(f[49])
      ? 'PublicSchool'
      : /^JUR Parks and Recreation/.test(f[49])
        ? 'Recreational'
        : /^OFFICE Building/.test(f[264])
          ? 'OfficeBuilding'
          : use === 'Town House'
            ? 'Residential'
            : use,
    structure_form: townhouse ? 'TownhouseRowhouse' : undefined,
    number_of_units: amount(f[239]) || undefined,
    property_structure_built_year: built,
    build_status: built || /^IMPS\b/.test(f[17]) ? 'Improved' : undefined,
  })
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    block: f[40] || null,
    lot: f[41] || null,
    section: f[39] || null,
    township: null,
    range: null,
  }
  const lat = row.mdp_latitude_mdp_field_digycord_converted_to_wgs84
  const lon = row.mdp_longitude_mdp_field_digxcord_converted_to_wgs84
  if (lat && lon) {
    const point = /^POINT \(([-\d.]+) ([-\d.]+)\)$/.exec(row.mappable_latitude_and_longitude)
    if (
      !(+lat > 39.18 && +lat < 39.39 && +lon > -76.73 && +lon < -76.51) ||
      (row.mappable_latitude_and_longitude &&
        (!point || Number(point[1]) !== +lon || Number(point[2]) !== +lat))
    )
      throw invalidSourceRecord;
    Object.assign(location, { latitude: +lat, longitude: +lon })
  }
  if (location.lot || location.block || location.section || location.latitude) {
    await emit('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', {
    name: 'Baltimore City SDAT assessment ' + id,
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const area = amount(f[242])
  const sqft = f[243] === 'S' ? area : null
  const acres = f[243] === 'A' ? area : null
  const width = amount(f[244])
  const depth = amount(f[245])
  const waterfront = /^Waterfront Property\b/.test(f[65])
  if (sqft || acres || width || depth || waterfront) {
    const lot = blank(lotKeys)
    if (waterfront) lot.view = 'Waterfront'
    lot.lot_width_feet = width || null
    lot.lot_length_feet = depth || null
    if (sqft || acres) {
      lot.lot_area_sqft = sqft
      if (acres) lot.lot_size_acre = acres
      lot.lot_type = (sqft ? sqft > 10890 : acres > 0.25)
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre'
    }
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const structure = blank(structureKeys)
  const stories = / (\d+)( 1\/2)? Story\b/.exec(f[264])
  if (stories) structure.number_of_stories = Number(stories[1]) + (stories[2] ? 0.5 : 0)
  const count = amount(f[240])
  if (count && stories && count !== structure.number_of_stories)
    throw Error('Conflicting story counts')
  if (count) structure.number_of_stories = count
  if (/^Brick \(/.test(f[263])) structure.exterior_wall_material_primary = 'Brick'
  if (townhouse && /^DWEL Center Unit\b/.test(f[265])) structure.attachment_type = 'Attached'
  if (townhouse && /^DWEL End Unit\b/.test(f[265])) structure.attachment_type = 'SemiDetached'
  if (Object.values(structure).some(Boolean)) {
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const utility = blank(utilityKeys)
  if (/^Public Sewer\b/.test(f[64])) utility.sewer_type = 'Public'
  if (/^Public Water\b/.test(f[63])) utility.water_source_type = 'Public'
  if (utility.water_source_type || utility.sewer_type) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }

  // Assessment years, not payment or billing years. Field 246 is unpopulated.
  const jurisdictions = new Set()
  const cycle = f[399]
  if (/^(19|20)\d{2}$/.test(cycle) && amount(f[172])) {
    const land = amount(f[164])
    const building = amount(f[165])
    for (const [field, offset] of [
      [172, 0],
      [161, 1],
    ]) {
      const value = amount(f[field])
      if (!value) continue
      const year = Number(cycle) - offset
      const tax = {
        tax_year: year,
        property_assessed_value_amount: value,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      }
      // Current-cycle appraisal components only for years in that cycle.
      if (
        /^(?:19|20)\d{2}\.(?:0[1-9]|1[0-2])$/.test(f[169]) &&
        year >= Number(f[169].slice(0, 4))
      ) {
        tax.property_building_amount = building
        tax.property_land_amount = land
        if (land !== null && building !== null && land + building > 0)
          tax.property_market_value_amount = land + building
      }
      // State and county report the same exempt assessment on fully exempt properties.
      const countyExempt = amount(f[offset ? 148 : 140])
      const stateExempt = amount(f[offset ? 150 : 143])
      if (countyExempt && countyExempt === stateExempt && countyExempt <= value) {
        tax.property_exemption_amount = countyExempt
      }
      const name = 'tax_' + year
      await emit('tax', tax, name)
      await link('property_has_tax', 'property', name)
      for (const [kind, label, field] of [
        ['Municipal', 'Baltimore City', offset ? 148 : 140],
        ['State', 'Maryland', offset ? 150 : 143],
      ]) {
        const exempt = amount(f[field])
        if (!exempt) continue
        const jurisdiction = 'tax_jurisdiction_' + kind.toLowerCase()
        if (!jurisdictions.has(kind)) {
          await emit(
            'tax_jurisdiction',
            { jurisdiction_type: kind, jurisdiction_name: label },
            jurisdiction,
          )
          jurisdictions.add(kind)
        }
        await link('tax_has_tax_jurisdiction', name, jurisdiction)
        const ex = 'tax_exemption_' + year + '_' + exempt
        if (!jurisdictions.has(ex)) {
          await emit('tax_exemption', { tax_year: year, exemption_value: exempt }, ex)
          jurisdictions.add(ex)
        }
        await link('tax_jurisdiction_has_tax_exemption', jurisdiction, ex)
      }
    }
  }

  const seen = new Set()
  let newer
  for (const offset of [0, 20, 40]) {
    const raw = f[89 + offset]
    const price = amount(f[90 + offset])
    if (!raw || raw === '0000.00.00') {
      if (price || f[80 + offset] || Number(f[79 + offset]) > 0)
        throw invalidSourceRecord;
      continue
    }
    const date = raw.replaceAll('.', '-')
    if (
      !/^(18|19|20)\d\d-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      date === '1899-12-30' ||
      (newer && newer < date)
    )
      throw invalidSourceRecord;
    if (date > new Date().toISOString().slice(0, 10)) throw invalidSourceRecord;
    // SDAT conveyance code 3 reports one amount for multiple parcels.
    const multiple = /multiple|multi[- ]?parcel|bulk sale|(?:^|\()3\)?$/i.test(f[87 + offset] || '')
    const classified = /(?:^|\()[124]\)?$/.test(f[87 + offset] || '')
    const parcelPrice = multiple || !classified ? null : price
    // Identical facts would collapse onto one entity during hashing.
    const signature = date + '/' + (parcelPrice || 0)
    if (seen.has(signature)) throw Error('Indistinguishable transfer segments')
    seen.add(signature)
    newer = date
    const sale = 'sales_history_' + offset
    const fact = { ownership_transfer_date: date }
    if (parcelPrice > 0) fact.purchase_price_amount = parcelPrice
    await emit('sales_history', fact, sale)
    await link('property_has_sales_history', 'property', sale)
    // Grantor references describe the grantor's own deed, not the deed of this transfer.
    if (!offset && +f[30] > 0 && +f[31] > 0) {
      await emit('deed', { book: f[30], page: f[31] })
      await link('sales_history_has_deed', sale, 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
    const grantor = clean(f[80 + offset])
    const person = /^([A-Z]{2,}), *([A-Z]+)(?: ([A-Z]+\.?))?$/.exec(grantor)
    const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
    if (
      /^(?:BANK OF [A-Z ]+|.+\b(?:LLC|INC|CORP|LLP|LTD|FSB)\.?)$/.test(grantor) &&
      !/(&(?! CO(?:MPANY)? (?:LLC|INC)$)| AND | ET AL )/.test(grantor)
    ) {
      await emit(
        'company',
        { name: f[80 + offset], sunbiz_document_number: null },
        'company_' + offset,
      )
      await link('sales_history_has_company', sale, 'company_' + offset)
    } else if (person && !/\b(TRUST|ESTATE|TRUSTEE|INC|LLC|ET AL|JR|SR|III|II)\b/.test(grantor)) {
      await emit(
        'person',
        {
          first_name: title(person[2]),
          last_name: title(person[1]),
          middle_name: title(person[3]),
          birth_date: null,
          prefix_name: null,
          suffix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        'person_' + offset,
      )
      await link('sales_history_has_person', sale, 'person_' + offset)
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
