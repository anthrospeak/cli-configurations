// All tables are part of the county assessor's current Realware parcel service.
const service =
  'https://services1.arcgis.com/BajuNXbtZNiBKFkx/arcgis/rest/services/AsrTblsCy/FeatureServer/'
const tables = { 7: 'assessment', 11: 'situs', 8: 'improvements' }
function rows(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map(({ attributes: row }) => {
    if (
      !row ||
      row.PARCELNO !== id ||
      !/^R\d+$/.test(row.ACCOUNTNO) ||
      !/^20\d\d$/.test(row.BUILDDATEID) ||
      (row.STATUSCODE && row.STATUSCODE !== 'A')
    )
      throw invalidSourceRecord;
    return row
  })
}

const suffixes = new Map(
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
    .split(' ')
    .map((x) => [x.toUpperCase(), x]),
)
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function address(s, profile) {
  const parts = [
    s.STREETNO,
    s.PREDIRECTION,
    s.STREETNAME,
    s.STREETTYPE,
    s.POSTDIRECTION,
    s.UNITNAME,
  ].map(clean)
  const [number, pre, street, suffix, post, unit] = parts
  const line = parts.filter(Boolean).join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    /\b(UNKNOWN|NONE|UNASSIGNED|TBD|UNNAMED|NO ADDRESS|UNIT|APT|STE|SPACE|BLDG)\b/.test(street) ||
    (suffix && !suffixes.has(suffix)) ||
    [pre, post].some((d) => d && !/^([NS][EW]?|[EW])$/.test(d)) ||
    (unit && (!/^[A-Z0-9-]+$/.test(unit) || /^(UNKNOWN|NONE|TBD)$/.test(unit))) ||
    clean(s.ADDRESS) !== line ||
    clean(profile.SITUS_ADD_DOR) !== line ||
    !/^[A-Z][A-Z '-]*$/.test(clean(s.CITY)) ||
    /^(UNKNOWN|NONE|TBD)$/.test(clean(s.CITY)) ||
    !/^8[56]\d{3}$/.test(s.ZIPCODE)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Yavapai',
    state_code: 'AZ',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffixes.get(suffix) || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: clean(s.CITY),
    postal_code: s.ZIPCODE,
    plus_four_postal_code: null,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const docs = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const data = {}
  let id
  if (docs.length !== Object.keys(tables).length) throw Error('Incomplete capture set')
  for (const [table, name] of Object.entries(tables)) {
    const request = docs.find((c) => c.name === name)?.request
    const query = request?.multiValueQueryString
    const match = /^PARCELNO='(\d{8}[A-Z]?)'(?: AND CHECKDIGIT='(\d)')?$/.exec(query?.where?.[0])
    if (
      request?.method !== 'GET' ||
      request.url !== service + table + '/query' ||
      !match ||
      query.where.length !== 1 ||
      Object.keys(query).length !== 5 ||
      query.outFields.join() !== '*' ||
      query.returnGeometry.join() !== 'false' ||
      query.orderByFields.join() !== 'OBJECTID ASC' ||
      query.f.join() !== 'json' ||
      (id && id !== match[1]) ||
      !input.capture_documents?.[name]
    )
      throw invalidSourceRecord;
    id = match[1]
    data[name] = rows(JSON.parse(await readCapture(name)), id)
    if (match[2] && data[name][0]?.CHECKDIGIT !== match[2]) throw Error('Invalid check digit')
    await writeJson('source_http_request_' + name, request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request_' + name,
      input.capture_documents[name],
    )
  }
  const [a] = data.assessment
  if (
    data.assessment.length !== 1 ||
    data.situs.length !== 1 ||
    a.PARLABEL?.replace(/-/g, '') !== id ||
    Object.values(data)
      .flat()
      .some((row) => row.ACCOUNTNO !== a.ACCOUNTNO || row.BUILDDATEID !== a.BUILDDATEID)
  )
    throw invalidSourceRecord;
  const site = address(data.situs[0], a)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(a.LEGAL_CLASS))
    property.property_usage_type = a.LEGAL_CLASS
  if (Number.isInteger(a.UNITCNT) && a.UNITCNT > 0) property.number_of_units = a.UNITCNT
  async function entity(type, value, source, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  }

  const homes = data.improvements.filter((r) =>
    /^(Single Family Residential|Affixed Mobile Home|Ranch \d Story|Condominium|Townhouse|Duplex)$/i.test(
      r.MOD_TYPE_D,
    ),
  )
  const home = homes.length === 1 ? homes[0] : null
  if (home) {
    property.property_type = home.MOD_TYPE_D === 'Affixed Mobile Home' ? 'ManufacturedHome' : 'Building'
    if (home.MOD_TYPE_D === 'Affixed Mobile Home') property.structure_form = 'MobileHome'
    if (
      Number.isInteger(home.CONST_YR) &&
      home.CONST_YR >= 1800 &&
      home.CONST_YR <= Number(a.BUILDDATEID)
    )
      property.property_structure_built_year = home.CONST_YR

    // Floor area is not conditioned or livable area. Exclude the one-unit
    // yard entries and require measured areas for every building, including garages.
    const buildings = data.improvements.filter((r) => !/Yard Improvements$/i.test(r.MOD_TYPE_D))
    if (new Set(buildings.map((r) => r.IMP_NUM)).size !== buildings.length)
      throw Error('Duplicate assessor improvement')
    if (
      buildings.every(
        (r) =>
          (r === home || /^(Garage|Guest House|Stable)$/i.test(r.MOD_TYPE_D)) &&
          Number.isInteger(r.TL_FL_AR) &&
          r.TL_FL_AR > 1 &&
          r.TL_FL_AR === r.IMPTLFLAR &&
          r.TL_FL_AR === r.IMPSF,
      )
    )
      property.total_area = String(buildings.reduce((sum, r) => sum + r.TL_FL_AR, 0))
    property.build_status = 'Improved'
  }

  await entity('property', property, 'assessment')
  await entity('normalized_address', site, 'situs')
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', { township: null, section: null, range: null, block: null }, 'situs')
  await link('property_has_location', 'property', 'location')

  await entity('parcel', { parcel_identifier: id }, 'assessment')
  await link('property_has_parcel', 'property', 'parcel')
  if (a.SIZE_ACRE_DOR > 0) {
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
    lot.lot_size_acre = a.SIZE_ACRE_DOR
    if (a.SIZE_ACRE_DOR !== 0.25)
      lot.lot_type =
        a.SIZE_ACRE_DOR > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await entity('lot', lot, 'assessment')
    await link('property_has_lot', 'property', 'lot')
  }
  if (home) {
    await link('property_has_source_http_request', 'property', 'source_http_request_improvements')
    if (home.STORY_COUNT > 0) {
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
      structure.number_of_stories = home.STORY_COUNT
      await entity('structure', structure, 'improvements')
      await link('property_has_structure', 'property', 'structure')
    }
  }
  if (!a.SECONDARY && /^[A-Z0-9 .,'-]+\b(?:LLC|INC\.?|CORPORATION|LTD\.?)$/i.test(a.NAME)) {
    await entity('company', { name: a.NAME, sunbiz_document_number: null }, 'assessment')
    await link('company_has_property', 'company', 'property')
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
