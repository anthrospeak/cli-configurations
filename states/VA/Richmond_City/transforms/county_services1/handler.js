// Richmond City Assessor, ProVal snapshot. The feature's property street
// has no locality or ZIP. Parcel numbers are fixed-width, space-padded text.
const url =
  'https://services1.arcgis.com/k3vhq11XkBNeeOfM/arcgis/rest/services/AssessorProVaGPINlImpDataPublish/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' && /^[CEWNS](?!0{10}$)\d{10}$/.test(id)
const query = (id) => ({
  where: ["parcel_id='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  returnCentroid: ['false'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (s) => s?.trim().replace(/\s+/g, ' ').toUpperCase() || ''
const positive = (n) => Number.isSafeInteger(n) && n > 0
const invalid =
  /\b(?:UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PO BOX|P O BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR)\b/
function address(text) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const unit =
    /(?: (?:UNIT |APT |STE |SUITE |# ?))([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = parts.shift()
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre =
    parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post =
    parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.pop()
  const type =
    {
      ROAD: 'Rd',
      STREET: 'St',
      DRIVE: 'Dr',
      LANE: 'Ln',
      AVENUE: 'Ave',
      COURT: 'Ct',
      CIRCLE: 'Cir',
      BOULEVARD: 'Blvd',
      HIGHWAY: 'Hwy',
      PLACE: 'Pl',
      TERRACE: 'Ter',
      PARKWAY: 'Pkwy',
      TURNPIKE: 'Tpke',
      TRAIL: 'Trl',
    }[suffix] ||
    'Rd St Dr Ln Ave Ct Cir Blvd Hwy Pl Ter Pkwy Tpke Trl Way Aly Mews Walk Plz Row Sq Loop Run Pike Path Rdg Park Grv Cres Pt'
      .split(' ')
      .find((t) => t.toUpperCase() === suffix)
  const name = parts.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    invalid.test(name) ||
    parts.some((p) => direction.test(p)) ||
    (unit && (invalid.test(unit[1]) || /^0+$/.test(unit[1])))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    city_name: null,
    county_name: 'Richmond city',
    state_code: 'VA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
function read(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const point = data.features[0].geometry
  if (
    data.spatialReference?.wkid !== 4326 ||
    !point ||
    !(
      point.x > -77.61 &&
      point.x < -77.38 &&
      point.y > 37.44 &&
      point.y < 37.61
    ) ||
    data.features.some(
      (f) => f.geometry?.x !== point.x || f.geometry.y !== point.y,
    )
  )
    throw invalidSourceRecord;
  const location = {
    latitude: point.y,
    longitude: point.x,
    lot: null,
    block: null,
    section: null,
    range: null,
    township: null,
  }
  const rows = data.features.map((f) => f.attributes)
  const r = rows[0],
    site = address(r.prop_street)
  for (const x of rows) {
    if (
      x.parcel_id?.trim() !== id ||
      !positive(x.lrsn) ||
      !positive(x.gisParcelID) ||
      x.lrsn !== r.lrsn ||
      x.gisParcelID !== r.gisParcelID ||
      JSON.stringify(address(x.prop_street)) !== JSON.stringify(site)
    )
      throw invalidSourceRecord;
  }

  if (
    rows.length !== 1 ||
    !positive(r.OBJECTID) ||
    !Number.isSafeInteger(r.eff_year) ||
    !/^20\d\d0101$/.test(String(r.eff_year)) ||
    !positive(r.tot) ||
    [r.Land, r.Impr].some((n) => !Number.isSafeInteger(n) || n < 0) ||
    r.Land + r.Impr !== r.tot
  )
    throw invalidSourceRecord;
  const tax = {
    tax_year: Math.floor(r.eff_year / 10000),
    property_land_amount: r.Land,
    property_building_amount: r.Impr,
    property_assessed_value_amount: r.tot,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }

  for (const v of [
    r.total_living_area,
    r.BsmtFin,
    r.BsmtArea,
    r.year_built,
    r.EfYr,
  ])
    if (v != null && (!Number.isSafeInteger(v) || v < 0))
      throw Error('Invalid building characteristic')
  if (
    [r.year_built, r.EfYr].some((y) => y && (y < 1600 || y > tax.tax_year)) ||
    r.BsmtFin > r.BsmtArea
  )
    throw invalidSourceRecord;
  return { site, tax, r, location }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeRelationship,
  writeJson,
}) {
  const [c, ...extra] = input.captures.captures,
    req = c?.request,
    q = req?.multiValueQueryString
  const id = q?.where?.[0]?.match(/^parcel_id='([CEWNS]\d{10})'$/)?.[1]
  if (
    !valid(id) ||
    extra.length ||
    c.name !== 'parcel' ||
    c.path !== 'captures/parcel.json' ||
    c.type !== 'json' ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== 6 ||
    Object.entries(query(id)).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    ) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    ) ||
    !input.capture_documents?.parcel
  )
    throw invalidSourceRecord;
  const { r, site, location, tax } = read(
    JSON.parse(await readCapture(c.name)),
    id,
  )
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const source = 'source_http_request'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.parcel,
  )
  async function emit(type, value, rel = type, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    if (rel) await link('property_has_' + rel, 'property', key)
  }
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  const prop = {
    parcel_identifier: r.parcel_id.trim(),
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }

  if (r.year_built) prop.property_structure_built_year = r.year_built
  if (r.EfYr) prop.property_effective_built_year = r.EfYr
  if (r.total_living_area) prop.livable_floor_area = String(r.total_living_area)
  if (r.year_built && (r.total_living_area || positive(r.total_comm_area)))
    prop.build_status = 'Improved'
  if (r.total_living_area && r.total_comm_area === 0)
    prop.property_usage_type = 'Residential'
  if (positive(r.total_comm_area) && r.total_living_area === 0)
    prop.property_usage_type = 'Commercial'

  await emit('property', prop, null)
  await emit('location', location)
  await emit('normalized_address', site, 'address')
  await emit('file', {
    name: 'Richmond City Assessor ProVal County ' + id + '.json',
    original_url,
  })

  await emit('parcel', { parcel_identifier: prop.parcel_identifier })
  await emit('tax', tax)
  if (r.total_living_area || r.BsmtArea) {
    const blank = {
      space_type: null,
      space_type_index: null,
      flooring_material_type: null,
      size_square_feet: null,
      has_windows: null,
      window_design_type: null,
      window_material_type: null,
      window_treatment_type: null,
      is_finished: null,
      furnished: null,
      paint_condition: null,
      flooring_wear: null,
      clutter_level: null,
      visible_damage: null,
      countertop_material: null,
      cabinet_style: null,
      fixture_finish_quality: null,
      design_style: null,
      natural_light_quality: null,
      decor_elements: null,
      pool_type: null,
      pool_equipment: null,
      spa_type: null,
      safety_features: null,
      view_type: null,
      lighting_features: null,
      condition_issues: null,
      is_exterior: null,
      pool_condition: null,
      pool_surface_type: null,
      pool_water_quality: null,
    }
    if (r.BsmtArea) {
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
      if (r.BsmtFin != null) {
        structure.finished_basement_area = r.BsmtFin
        structure.unfinished_basement_area = r.BsmtArea - r.BsmtFin
      }
      await emit('structure', structure)
      if (r.BsmtFin != null)
        for (const [index, area, finished] of [
          [1, r.BsmtFin, true],
          [2, r.BsmtArea - r.BsmtFin, false],
        ]) {
          if (!area) continue
          const key = 'layout_basement_' + index
          await emit(
            'layout',
            {
              ...blank,
              space_type: 'Basement',
              space_type_index: String(index),
              size_square_feet: area,
              is_exterior: false,
              is_finished: finished,
            },
            'layout',
            key,
          )
          await link('layout_has_structure', key, 'structure')
        }
    }
    if (r.total_living_area) {
      await emit(
        'layout',
        {
          ...blank,
          space_type: 'Living Area',
          space_type_index: '1',
          size_square_feet: r.total_living_area,
          is_finished: true,
          is_exterior: false,
        },
        'layout',
        'layout_living',
      )
      if (r.BsmtArea)
        await link('layout_has_structure', 'layout_living', 'structure')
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
