const url =
  'https://mdgeodata.md.gov/imap/rest/services/PlanningCadastre/MD_PropertyData/MapServer/0/query'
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
function query(id) {
  return {
    where: ["JURSCODE='BACI' AND ACCTID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const feature = data.features[0],
    a = feature.attributes
  if (
    a?.ACCTID !== id ||
    a.JURSCODE !== 'BACI' ||
    (a.CT2020 && !a.CT2020.startsWith('24510')) ||
    (a.BG2020 && !a.BG2020.startsWith('24510'))
  )
    throw invalidSourceRecord;
  checkBlock(id, a.SECTION, a.BLOCK, a.LOT)
  checkReference(a.SDATWEBADR, id)
  return feature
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

function premise(a) {
  const [number, pre, street, type, city, zip, plus] = [
    a.PREMSNUM,
    a.PREMSDIR,
    a.PREMSNAM,
    a.PREMSTYP,
    a.PREMCITY,
    a.PREMZIP,
    a.PREMZIP2,
  ].map(clean)
  const line = [number, pre, street, type].filter(Boolean).join(' ')
  const unit = clean(a.STRTUNT).replace(/^(?:(?:UNIT|STE|APT|SUITE) +|# *)/, '')
  const legal = [a.LEGAL1, a.LEGAL2, a.LEGAL3].map(clean).join(' ')
  for (const match of legal.matchAll(
    /(?:^| )(?:IMPS)?(?:UNIT|U|APT|STE|SUITE) +#?([A-Z0-9-]+)\b/g,
  )) {
    if (match[1] !== unit) throw invalidSourceRecord;
  }
  if (
    a.ADDRTYP !== 'P' ||
    (clean(a.STRTUNT) && !unit) ||
    (clean(a.ADDRESS) !== line &&
      !(unit && [' UNIT ', ' APT ', ' #'].some((tag) => clean(a.ADDRESS) === line + tag + unit))) ||
    clean(a.STRTNUM) !== number ||
    clean(a.STRTDIR) !== pre ||
    clean(a.STRTNAM) !== street ||
    clean(a.STRTTYP) !== type ||
    clean(a.STRTSFX) ||
    clean(a.CITY) !== city ||
    clean(a.ZIPCODE) !== zip ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(street) ||
    (!unit && (a.RESITYP === 'CN' || /Condominium/i.test(a.DESCLU))) ||
    /^(?:UNIT|STE|APT|SUITE)$/.test(unit)
  )
    throw invalidSourceRecord;
  return address(number, pre, street, type, '', unit, city, zip, plus)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    request = captures[0]?.request,
    q = request?.multiValueQueryString
  const id = /^JURSCODE='BACI' AND ACCTID='(03\d{8}[ A-Z0-9][A-Z0-9]{3})'$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    captures.length !== 1 ||
    captures[0].name !== 'point' ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const { attributes: a, geometry } = parcel(JSON.parse(await readCapture('point')), id)
  const site = premise(a)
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
    input.capture_documents.point,
  )

  const condo = /Condominium/i.test(a.DESCLU),
    townhouse = /^Town House/.test(a.DESCLU) || /^STRY (?:TH |Townhouse[- ])/.test(a.DESCSTYL)
  const use = /^(Residential|Commercial|Industrial|Agricultural)\b/.exec(a.DESCLU)?.[1]
  const built =
    /^[12]\d{3}$/.test(a.YEARBLT) && +a.YEARBLT <= new Date().getUTCFullYear()
      ? +a.YEARBLT
      : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: condo ? 'Unit' : 'LandParcel',
    property_legal_description_text:
      [a.LEGAL1, a.LEGAL2, a.LEGAL3].filter(Boolean).join(' ') || null,
    property_usage_type: /^JUR Schools \(Public/.test(a.DESCEXCL)
      ? 'PublicSchool'
      : /^JUR Parks & Recreation/.test(a.DESCEXCL)
        ? 'Recreational'
        : /^OFFICE Office Building/.test(a.DESCBLDG)
          ? 'OfficeBuilding'
          : /^Town House/.test(a.DESCLU)
            ? 'Residential'
            : use,
    ownership_estate_type: condo ? 'Condominium' : undefined,
    structure_form: townhouse ? 'TownhouseRowhouse' : undefined,
    subdivision: a.DESCSUBD || undefined,
    zoning: a.ZONING || undefined,
    number_of_units: a.BLDG_UNITS || undefined,
    property_structure_built_year: built,
    build_status: built || /^IMPS/.test(a.LEGAL1) ? 'Improved' : undefined,
  })
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    block: a.BLOCK || null,
    lot: a.LOT || null,
    section: a.SECTION || null,
    township: null,
    range: null,
  }
  if (geometry) {
    if (!(geometry.y > 39.18 && geometry.y < 39.39 && geometry.x > -76.73 && geometry.x < -76.51))
      throw invalidSourceRecord;
    Object.assign(location, { latitude: geometry.y, longitude: geometry.x })
  }
  if (geometry || location.lot || location.block || location.section) {
    await emit('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', {
    name: 'State of Maryland - MD iMAP, MDP, SDAT - Baltimore City parcel point ' + id,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll('+', '%20'),
  })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const lot = blank(lotKeys)
  const sqft = a.LUOM === 'S' ? a.LANDAREA : null
  if (sqft > 0) lot.lot_area_sqft = sqft
  if (a.ACRES > 0) lot.lot_size_acre = a.ACRES
  if (sqft > 0 || a.ACRES > 0)
    lot.lot_type = (sqft > 0 ? sqft > 10890 : a.ACRES > 0.25)
      ? 'GreaterThanOneQuarterAcre'
      : 'LessThanOrEqualToOneQuarterAcre'
  if (a.PFLW === '1') lot.view = 'Waterfront'
  if (a.WIDTH > 0) lot.lot_width_feet = a.WIDTH
  if (a.DEPTH > 0) lot.lot_length_feet = a.DEPTH
  if (Object.values(lot).some(Boolean)) {
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const structure = blank(structureKeys)
  const stories = / (\d+(?:\.5)?) Story\b/.exec(a.DESCSTYL)?.[1]
  if (stories && a.BLDG_STORY && +stories !== a.BLDG_STORY) throw Error('Inconsistent story counts')
  if (stories || a.BLDG_STORY) structure.number_of_stories = Number(stories || a.BLDG_STORY)
  if (a.DESCCNST === 'CNST Brick') structure.exterior_wall_material_primary = 'Brick'
  if (townhouse && a.DESCBLDG === 'DWEL Center Unit') structure.attachment_type = 'Attached'
  if (townhouse && a.DESCBLDG === 'DWEL End Unit') structure.attachment_type = 'SemiDetached'
  if (Object.values(structure).some(Boolean)) {
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const utility = blank(utilityKeys)
  if (a.PFUW === '1') utility.water_source_type = 'Public'
  if (a.PFUS === '1') utility.sewer_type = 'Public'
  if (utility.sewer_type || utility.water_source_type) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }

  if (!a.TRADATE) {
    if (a.CONSIDR1 || a.CONVEY1) throw Error('Missing transfer date')
    return
  }
  const date = String(a.TRADATE).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
  if (
    !/^(18|19|20)\d\d-\d\d-\d\d$/.test(date) ||
    date === '1899-12-30' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    date > new Date().toISOString().slice(0, 10)
  )
    throw invalidSourceRecord;
  const sale = { ownership_transfer_date: date }
  if (a.CONSIDR1 != null && (!Number.isFinite(a.CONSIDR1) || a.CONSIDR1 < 0))
    throw Error('Invalid consideration')
  // Code 3 is a multiple-parcel transaction. Unknown conveyances also lack allocation.
  if (a.CONSIDR1 > 0 && [1, 2, 4].includes(a.CONVEY1)) sale.purchase_price_amount = a.CONSIDR1
  await emit('sales_history', sale)
  await link('property_has_sales_history', 'property', 'sales_history')
  if (+a.DR1LIBER > 0 && +a.DR1FOLIO > 0) {
    await emit('deed', { book: a.DR1LIBER, page: a.DR1FOLIO })
    await link('sales_history_has_deed', 'sales_history', 'deed')
    await link('deed_has_file', 'deed', 'file')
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
