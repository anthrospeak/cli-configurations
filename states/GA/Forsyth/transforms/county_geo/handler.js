const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => text(v).toUpperCase()
const streetKey = (v) =>
  upper(v)
    .replace(/\./g, '')
    .replace(
      /\b(ROAD|LANE|DRIVE|WY|TRAIL|COURT|STREET|AVENUE|TRACE)$/,
      (x) =>
        ({
          ROAD: 'RD',
          LANE: 'LN',
          DRIVE: 'DR',
          WY: 'WAY',
          TRAIL: 'TRL',
          COURT: 'CT',
          STREET: 'ST',
          AVENUE: 'AVE',
          TRACE: 'TRCE',
        })[x],
    )

function address(line) {
  const parts = streetKey(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const suffix =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'
      .split(' ')
      .find((v) => upper(v) === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(UNIT|STE|APT|SUITE)\b|#/.test(upper(line)) ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(parts.join(' ')) ||
    /\b(UNKNOWN|UNASSIGNED|TBD|UNNAMED|NOT ASSIGNED|NO ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX)\b/.test(
      upper(line),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: null,
    route_number: null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Forsyth',
  }
}

async function context(ctx) {
  const { input, readCapture, writeJson, writeRelationship } = ctx
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const requests = {}
  for (const { name, request } of input.captures.captures) {
    const key = 'source_http_request_' + name.replace(/-/g, '_')
    requests[name] = key
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function put(type, key, value, ...sources) {
    await writeJson(key, value)
    for (const src of sources) await link(type + '_has_source_http_request', key, requests[src])
  }

  if (input.captures.captures.length !== 1) throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('gis'))
  const { request } = input.captures.captures[0]
  const { attributes: p, centroid } = data.features?.[0] ?? {}
  const id = p?.PARCELID
  if (
    !id ||
    data.exceededTransferLimit ||
    data.features.length !== 1 ||
    request.multiValueQueryString.where[0] !== "PARCELID='" + id + "'" ||
    p.BUILDING
  )
    throw invalidSourceRecord;
  await put('normalized_address', 'normalized_address', address(p.SITEADDRESS), 'gis')
  await put('parcel', 'parcel', { parcel_identifier: id }, 'gis')
  const built =
    Number.isInteger(p.RESYRBLT) &&
    p.RESYRBLT > 1600 &&
    p.RESYRBLT <= Number(p.TAXYEAR) &&
    p.BLDGAREA > 0
  await put(
    'property',
    'property',
    {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      ...(built && { build_status: 'Improved', property_structure_built_year: p.RESYRBLT }),
      ...(p.BLDGAREA >= 10 && { total_area: String(p.BLDGAREA) }),
      ...(/Residential|Town Home/i.test(p.USEDSCRP) && { property_usage_type: 'Residential' }),
      ...(p.USEDSCRP === 'Town Home' && { structure_form: 'TownhouseRowhouse' }),
      subdivision: text(p.CNVYNAME) || null,
      zoning: text(p.ZONING) || null,
    },
    'gis',
  )
  await put(
    'location',
    'location',
    {
      township: null,
      range: null,
      section: null,
      block: null,
      lot: null,
      ...(centroid?.x < -80 &&
        centroid.x > -86 &&
        centroid.y > 30 &&
        centroid.y < 36 && { longitude: centroid.x, latitude: centroid.y }),
    },
    'gis',
  )
  for (const type of ['parcel', 'location', 'address'])
    await link('property_has_' + type, 'property', type === 'address' ? 'normalized_address' : type)
  return { p, put, link, built }
}
async function mapPreparedRecord(ctx) {
  const c = await context(ctx)
  const { p, put, link } = c
  await land(c)
  if (c.built && p.FLOORCOUNT > 0) await structure(c, 'property')
  const year = Number(p.TAXYEAR)
  if (!Number.isInteger(year) || year < 1900) throw invalidSourceRecord;
  for (const [name, tax_year, assessment, taxable, land] of [
    ['tax', year, p.CNTASSDVAL, p.CNTTXBLVAL, p.LNDVALUE],
    ['tax_prior', year - 1, p.PRVASSDVAL, p.PRVTXBLVAL, null],
  ]) {
    if (![assessment, taxable, land].some(Number.isFinite)) continue
    await put(
      'tax',
      name,
      {
        tax_year,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        ...(Number.isFinite(assessment) && { property_assessed_value_amount: assessment }),
        ...(Number.isFinite(taxable) && { property_taxable_value_amount: taxable }),
        ...(Number.isFinite(land) && { property_land_amount: land }),
      },
      'gis',
    )
    await link('property_has_tax', 'property', name)
  }
}
async function structure({ p, put, link }, parent) {
  if (p.FLOORCOUNT > 0) {
    await put(
      'structure',
      'structure',
      {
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
        number_of_stories: p.FLOORCOUNT,
      },
      'gis',
    )
    await link(parent + '_has_structure', parent, 'structure')
  }
}
async function land({ p, put, link }) {
  if (p.STATEDAREA > 0) {
    await put(
      'lot',
      'lot',
      {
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
        lot_size_acre: p.STATEDAREA,
      },
      'gis',
    )
    await link('property_has_lot', 'property', 'lot')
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
