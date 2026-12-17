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
  const legal =
    ['Legal_Desc', 'Legal_De_1', 'Legal_De_2', 'Legal_De_3']
      .map(field)
      .filter((x) => x && x !== 'NA')
      .join(' ') || null
  const year = Number(field('Bldg1_YrBu'))
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (year >= 1000 && year <= 9999) {
    property.property_structure_built_year = year
    property.build_status = 'Improved'
  }
  if (Number(field('Bldg1_Beds')) > 0) property.property_usage_type = 'Residential'
  const sub = legal?.match(/#SU:?\s*([^#]+)(?:#|$)/)?.[1].trim()
  if (sub) property.subdivision = sub
  const zoning = [field('Zoning_Pri'), field('Zoning_Sec')].filter(Boolean).join(', ')
  if (zoning) property.zoning = zoning
  await emit('property', 'property', property, parcelSource)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    lot: legal?.match(/^LOT\s+([\w-]+)/i)?.[1] ?? null,
    block: legal?.match(/\bBLOCK\s+([\w-]+)/i)?.[1] ?? null,
    township: null,
    section: null,
    range: null,
  }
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
  await link('property_has_parcel', 'property', 'parcel')
  const center = row.centroid_geom?.match(/^POINT\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)$/)
  if (center) {
    location.longitude = Number(center[1])
    location.latitude = Number(center[2])
  }
  await emit('location', 'location', location, parcelSource)
  await link('property_has_location', 'property', 'location')
  if (center) await link('location_has_source_http_request', 'location', layerSource)
  const ring = row.wkt_geom?.match(/^POLYGON\s*\(\(([^()]+)\)\)$/)
  if (ring) {
    const polygon = ring[1].split(',').map((pair) => {
      const [longitude, latitude] = pair.trim().split(/\s+/).map(Number)
      return { longitude, latitude }
    })
    if (
      polygon.length < 4 ||
      polygon.some((p) => !Number.isFinite(p.longitude) || !Number.isFinite(p.latitude)) ||
      polygon[0].latitude !== polygon.at(-1).latitude ||
      polygon[0].longitude !== polygon.at(-1).longitude
    )
      throw Error('Invalid boundary')
    await emit('geometry', 'geometry', { polygon }, layerSource)
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = Number(field('Acreage'))
  if (acres > 0) {
    // Legal descriptions give edge lengths without identifying frontage.
    const lot = {
      lot_area_sqft: Math.round(acres * 43560),
      lot_size_acre: acres,
      lot_width_feet: null,
      lot_length_feet: null,
    }
    for (const key of 'lot_type landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues'.split(
      ' ',
    ))
      lot[key] = null
    await emit('lot', 'lot', lot, parcelSource)
    await link('property_has_lot', 'property', 'lot')
  }
  if (built && beds > 0 && heated > 0) await layouts('property')
  // The ownership edge is deprecated. Keep the named party and mailing
  // address tied to the GIS source, without assuming a purchase or sale.
  const owner = clean(field('Owner_Name')).replace(/\s+\/JTWRS$/, '')
  const company = /\b(LLC|INC|CORP|CORPORATION|LP|LTD|COMPANY)\b/.test(owner)
  const person = owner.match(/^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/)
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase())
  if (company || (person && !/\b(TRUST|HEIRS|ESTATE|ETAL|ET AL|JR|SR|II|III)\b/.test(owner))) {
    const type = company ? 'company' : 'person'
    await emit(
      type,
      type,
      company
        ? { name: owner, sunbiz_document_number: null }
        : {
            last_name: title(person[1]),
            first_name: title(person[2]),
            middle_name: person[3] ? title(person[3]) : null,
            prefix_name: null,
            suffix_name: null,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          },
      parcelSource,
    )
    const mail = clean([field('Owner_Addr'), field('Owner_Ad_1')].filter(Boolean).join(' '))
    const base = mail.match(/^(\d+[A-Z]? .+?)(?: (?:STE |UNIT |APT |#\s*)([\w-]+))?$/)
    const zip = field('Owner_Zip'),
      state = field('Owner_Stat'),
      city = clean(field('Owner_City'))
    if (base && /^[A-Z]{2}$/.test(state) && /^[A-Z '\-]+$/.test(city) && /^\d{5}(-\d{4})?$/.test(zip)) {
      let key = 'normalized_address'
      if (
        street(base[1]) !== site ||
        city !== situs.city_name ||
        state !== 'SC' ||
        zip !== situs.postal_code ||
        base[2]
      ) {
        const data = address(base[1], city, state, zip)
        data.unit_identifier = base[2] ?? null
        key = 'normalized_address_mailing'
        await emit('normalized_address', key, data, parcelSource)
      }
      await link(type + '_has_mailing_address', type, key)
    }
  }
}
