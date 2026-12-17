import { load } from 'cheerio'

const clean = (s) => s.trim().toUpperCase().replace(/\s+/g, ' ')
function street(s) {
  const words = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    TRAIL: 'TRL',
    PLACE: 'PL',
  }
  return clean(s)
    .replace(/\./g, '')
    .replace(/\b[A-Z]+$/, (w) => words[w] || w)
}
function address(line, city, state, zip) {
  const parts = street(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'St Ave Way Ln Ct Dr Rd Hwy Blvd Cir Ter Trl Pl Pt Path Run Loop Pkwy Sq Aly Xing Cv Rdg Pass Bnd Grv Ext Walk Gln Hts'
      .split(' ')
      .find((v) => v.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(?:APT|STE|UNIT|SUITE)\b|#/.test(line) ||
    !/^[A-Z '\-]+$/.test(city) ||
    !/^\d{5}(-\d{4})?$/.test(zip)
  )
    throw Error('Incomplete or ambiguous address')
  return {
    country_code: 'US',
    state_code: state,
    city_name: city,
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    route_number: null,
    unit_identifier: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  async function emit(type, key, entity, src) {
    await writeJson(key, entity)
    await link(type + '_has_source_http_request', key, src)
  }
  const $ = load(await readCapture('parcel'), { xmlMode: true })
  const field = (k) =>
    $('Parcel > ' + k)
      .text()
      .trim()
  const id = field('TMS'),
    site = street(field('Address'))
  const req = request('parcel')
  if (
    !/^R\d{5}-\d\d-\d\d[A-Z]?$/.test(id) ||
    field('OptedOut') !== '0' ||
    req.url !== 'https://richlandmaps.com/apps/api/GetParcelData.php' ||
    req.multiValueQueryString.taxId.join() !== id
  )
    throw Error('Parcel or request mismatch')
  for (const value of [
    input.parcel?.parcel_identifier,
    input.parcel?.parcel_id,
    input.captures.request_identifier,
  ]) {
    if (
      value != null &&
      (typeof value !== 'string' ||
        value.trim().toUpperCase().replace(/^R/, '').replace(/-/g, '') !== id.slice(1).replace(/-/g, ''))
    )
      throw Error('Seed mismatch')
  }
  // GIS supplies the city/ZIP in its situs slug. Never borrow mailing locality.
  const slug = clean(field('Zillow_Addr')).match(/^(\d+[A-Z]?)-(.+?)-([A-Z '\-]+)-SC-(\d{5})$/)
  if (
    !slug ||
    street(slug[1] + ' ' + slug[2]) !== site ||
    street([field('Address_Nu'), field('Address_Di'), field('Address_Na')].join(' ')) !== site
  )
    throw Error('Conflicting GIS addresses')
  const situs = { ...address(site, slug[3], 'SC', slug[4]), county_name: 'Richland' }
  const parcelSource = await source('parcel')
  await emit('normalized_address', 'normalized_address', situs, parcelSource)
  const layerReq = request('layer')
  const rows = JSON.parse(await readCapture('layer')).data
  const row = rows?.[0]
  if (
    layerReq.url !== 'https://richlandmaps.com/apps/api/layers/GetParcels.php' ||
    layerReq.multiValueQueryString.where.join() !== 'tms=' + id ||
    rows.length !== 1 ||
    row.TMS !== id ||
    street(row.Situs) !== site ||
    row.optedout !== 'false' ||
    row.gid !== field('GID')
  )
    throw Error('Parcel layer mismatch')
  const layerSource = await source('layer')
  await emit('parcel', 'parcel', { parcel_identifier: id }, parcelSource)
  await link('parcel_has_source_http_request', 'parcel', layerSource)
  const built = Number(row.Year_Built),
    heated = Number(row.Heated_SqFt),
    total = Number(row.Total_SqFt)
  const beds = Number(row.Num_Beds),
    baths = Number(row.Num_Baths)
  if (
    built !== Number(field('Bldg1_YrBu')) ||
    heated !== parseInt(field('Heated_SQF').replace(/,/g, ''), 10) ||
    beds !== Number(field('Bldg1_Beds')) ||
    baths !== Number(field('Bldg1_Bath'))
  )
    throw Error('Building conflict')
  async function layouts(parent) {
    const spaces = []
    function add(space_type, index, extra = {}) {
      const defaults = {}
      for (const k of 'flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues pool_condition pool_surface_type pool_water_quality'.split(
        ' ',
      ))
        defaults[k] = null
      spaces.push({
        ...defaults,
        space_type,
        space_type_index: String(index),
        is_exterior: false,
        is_finished: true,
        building_number: 1,
        ...extra,
      })
    }
    // Heated residential space supports an interior layout. The GIS does
    // not report floor counts, construction materials, or room dimensions.
    if (
      !(
        built >= 1000 &&
        built <= 9999 &&
        heated > 0 &&
        total >= heated &&
        Number.isInteger(beds) &&
        beds > 0 &&
        beds <= 100 &&
        baths >= 0 &&
        baths <= 100 &&
        Number.isInteger(baths * 2)
      )
    )
      throw Error('Insufficient residential building detail')
    add('Building', 1, { built_year: built, total_area_sq_ft: total, heated_area_sq_ft: heated })
    for (let i = 1; i <= beds; i++) add('Bedroom', i)
    for (let i = 1; i <= baths; i++) add('Full Bathroom', i)
    if (baths % 1 === 0.5) add('Half Bathroom / Powder Room', 1)
    for (const [i, space] of spaces.entries()) {
      const key = 'layout_' + (i + 1)
      await emit('layout', key, space, layerSource)
      if (parent === 'property' || i === 0) await link(parent + '_has_layout', parent, key)
    }
  }
  // Assessor construction evidence only. No permit, price or completion day inferred.
  await emit(
    'property_improvement',
    'property_improvement',
    {
      improvement_type: 'ResidentialConstruction',
      improvement_status: 'Completed',
      completion_date: null,
      contractor_type: null,
    },
    layerSource,
  )
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await layouts('property_improvement')
}
