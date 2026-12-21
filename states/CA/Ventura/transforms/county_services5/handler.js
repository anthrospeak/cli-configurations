// County of Ventura RMA, Ventura_County_Parcels (2018 snapshot).
// Select the property columns at the service. Owner and mailing data are excluded.
const endpoint =
  'https://services5.arcgis.com/umIjvohPcWJU5ij6/arcgis/rest/services/Ventura_County_Parcels/FeatureServer/0/query'
const fields =
  'APN,APN_SUFFIX,APN10,APN_STATUS,MULTI,VOID_YR,SITUS,SITUS_NR,SITUS_DIR,SITUS_STRE,SITUS_TYP,SITUS_UNIT,CONDO_UNIT,CONDO_BLDG,MH_SPACE,TRACT,BLK,LOT,LOT_SUB,MAP_NR,SITE_USE,ZONE,YR_BLT,DT_SALE,DOC_NR,DOC_DT,DOC_TYPE,EFF_DOC_DT' +
  ',SQ_FT_L,ACREAGE,LOT_WIDTH,LOT_DEPTH,FRONTAGE,FLR_1A,FLR_2A,FLR_3A,BAL_A,POR_A,BSMT_A,ADDN_1A,ADDN_2A,OTHER_A,GAR_A,CARPT_A,PAT_A,EN_PAT_A,POOL_A,DECK_A,FP,BEDS,FAM_DEN,DINING,UTIL_RM,OTHER_RMS,TOT_RMS,BATHS,OFFICE_A,MEZZ_A,RETAIL_A,SHOP_A,STORAGE_A,WHSE_A'
const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{9}|9{9})\d{9,10}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: [(id.length === 10 ? 'APN10' : 'APN') + "='" + id + "'"],
    outFields: [fields],
    outSR: ['4326'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    f: ['json'],
  }
}
const invalid =
  /\b(?:UNKNOWN|NONE|NULL|NA|N A|TBD|TBA|UNK|UNNAMED|UNASSIGNED|UNAVAILABLE|VARIOUS|MULTIPLE|UNDETERMINED|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|NO STREET|NO SITUS|VACANT|PO BOX|INVALID|REDACTED|PRIVATE|TEST|X+)\b/
function site(a) {
  const number = text(a.SITUS_NR),
    pre = text(a.SITUS_DIR),
    name = text(a.SITUS_STRE)
  const type = text(a.SITUS_TYP),
    rawUnit = text(a.SITUS_UNIT)
  const unit = rawUnit.replace(/^(?:UNIT |APT |STE |SUITE |#)\s*/, '')
  const full = [number, pre, name, type, rawUnit].filter(Boolean).join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (pre && !/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(pre)) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /[^A-Z0-9 '.-]/.test(name) ||
    invalid.test(full) ||
    /^(?:UNIT|APT|STE|BLDG|SUITE|SPACE|LOT)$/.test(unit) ||
    /\b(?:UNIT|STE|APT|SUITE|LOT|SPACE|BLDG|TRAILER|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    text(a.SITUS) !== full
  )
    throw invalidSourceRecord;
  if (
    (rawUnit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^(?:0+|\d+-\d+)$/.test(unit))) ||
    [a.CONDO_UNIT, a.MH_SPACE].some((v) => text(v) && text(v).replace(/^#/, '') !== unit) ||
    text(a.CONDO_BLDG)
  )
    throw invalidSourceRecord;
  const expanded = {
    AV: 'AVE',
    BL: 'BLVD',
    CI: 'CIR',
    HY: 'HWY',
    PK: 'PKWY',
    PLZ: 'PLZ',
    WY: 'WAY',
    TR: 'TRL',
    TE: 'TER',
  }
  const end = expanded[type] || type
  const known =
    'ALY AVE BLVD CIR CT DR EXPY FWY HWY LN LOOP PKWY PL PLZ RD SQ ST TER TRL WAY CV PT ROW PATH RTE RUN WALK XING'.split(
      ' ',
    )
  if ((type && !known.includes(end)) || (!type && known.includes(name.split(' ').at(-1))))
    throw Error('Ambiguous situs suffix')
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: end ? end[0] + end.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: null,
    county_name: 'Ventura',
    state_code: 'CA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function date(value) {
  const d = text(value)
  if (!d || /^0+$/.test(d)) return null
  const iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6)
  if (
    !/^\d{8}$/.test(d) ||
    d <= '19000101' ||
    d > '20181129' ||
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    throw invalidSourceRecord;
  return iso
}
function history(a) {
  const sale = date(a.DT_SALE)
  const kind = { GD: 'Grant Deed', QD: 'Quitclaim Deed' }[text(a.DOC_TYPE)]
  // Other document codes alone do not establish a transfer. Never attach a
  // subsequent recorded document to a different sale date.
  const recorded = kind ? date(a.DOC_DT) : null
  if (recorded && text(a.EFF_DOC_DT) && date(a.EFF_DOC_DT) !== recorded)
    throw invalidSourceRecord;
  if (recorded && typeof a.DOC_NR !== 'string' && a.DOC_NR != null)
    throw Error('Expected instrument number as text')
  const instrument = text(a.DOC_NR)
  if (recorded && instrument && !/^(?!0+$)\d+$/.test(instrument)) throw invalidSourceRecord;
  const days = [...new Set([sale, recorded].filter(Boolean))].sort().reverse()
  return days.map((day) => ({
    day,
    deed:
      day === recorded
        ? { deed_type: kind, ...(instrument ? { instrument_number: instrument } : {}) }
        : null,
  }))
}
function record(data, id) {
  query(id)
  if (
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
    typeof a.APN !== 'string' ||
    !/^\d{9}$/.test(a.APN) ||
    typeof a.APN_SUFFIX !== 'string' ||
    !/^\d$/.test(a.APN_SUFFIX) ||
    a.APN + a.APN_SUFFIX !== a.APN10 ||
    (id !== a.APN10 && id !== a.APN) ||
    a.MULTI !== 1 ||
    text(a.VOID_YR) ||
    text(a.APN_STATUS) ||
    fields.split(',').some((k) => !Object.hasOwn(a, k))
  )
    throw invalidSourceRecord;
  const address = site(a),
    transfers = history(a)

  return { feature, a, address, transfers }
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    longitude < -121 ||
    longitude > -118 ||
    latitude < 33 ||
    latitude > 35
  )
    throw invalidSourceRecord;
  return { longitude, latitude }
}
function propertyData(a) {
  const p = {
    parcel_identifier: a.APN10,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const tract = text(a.TRACT)
  if (tract && !/^0+$/.test(tract)) p.subdivision = 'TRACT ' + tract
  const zone = text(a.ZONE)
  if (zone && !invalid.test(zone) && zone !== 'N/A') p.zoning = zone
  const year = text(a.YR_BLT)
  if (/^(?:18|19|20)\d{2}$/.test(year) && +year <= 2018) p.property_structure_built_year = +year
  // Ventura Public Works, Assessment Formula and Impervious Factors, Appendix A.
  const use = text(a.SITE_USE)
  if (['1110', '1111', '1112', '1128', '1129', '1160'].includes(use))
    p.property_usage_type = 'Residential'
  if (use === '2020') p.property_usage_type = 'Manufacturing'
  if (use === '4100') p.property_usage_type = 'GolfCourse'
  if (use === '6900') p.property_usage_type = 'Church'
  return p
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const list = input.captures.captures,
    cap = list[0],
    req = cap?.request
  const q = req?.multiValueQueryString
  const id = /^APN(?:10)?='(\d{9,10})'$/.exec(q?.where?.[0])?.[1]
  if (
    list.length !== 1 ||
    cap.name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== endpoint ||
    !id ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id)
  )
    throw invalidSourceRecord;
  const expected = query(id)
  if (
    Object.keys(expected).length !== Object.keys(q).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw Error('Conflicting parcel query')
  const { a, feature, address, transfers } = record(JSON.parse(await readCapture('parcel')), id)
  const center = feature.centroid ? point(feature.centroid.x, feature.centroid.y) : {}
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, value, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('property', propertyData(a))
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: null,
    range: null,
    section: null,
    block: text(a.BLK) || null,
    lot: text(a.LOT) ? [text(a.LOT), text(a.LOT_SUB)].filter(Boolean).join(' ') : null,
    ...center,
  })
  await link('property_has_location', 'property', 'location')
  const description = transfers
    .map(
      (t) =>
        t.day + (t.deed ? ' ' + t.deed.deed_type + ' ' + (t.deed.instrument_number || '') : ''),
    )
    .join(', ')
  await emit('file', {
    name: 'Ventura County parcel ' + a.APN10 + ' (2018 GIS extract) ' + description,
    original_url:
      endpoint +
      '?' +
      Object.keys(expected)
        .map((key) => key + '=' + encodeURIComponent(expected[key][0]).replaceAll("'", '%27'))
        .join('&'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: a.APN10 })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = feature.geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw invalidSourceRecord;
  // Never drop a hole or treat a multipart boundary as a single ring.
  const shape = { ...center }
  if (rings.length === 1) {
    const ring = rings[0]
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    shape.polygon = ring.map(([x, y]) => point(x, y))
  }
  if (Object.keys(shape).length) {
    await emit('geometry', shape)
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const integer = (v) => (/^\d+$/.test(text(v)) && +v > 0 && Number.isSafeInteger(+v) ? +v : null)
  const sqft = integer(a.SQ_FT_L),
    acres = +a.ACREAGE > 0 && Number.isFinite(+a.ACREAGE) ? +a.ACREAGE : null
  if (sqft && acres && Math.abs(sqft / 43560 - acres) > 0.011) throw Error('Conflicting lot areas')
  const width = integer(a.LOT_WIDTH),
    depth = integer(a.LOT_DEPTH)
  if (sqft || acres || width || depth) {
    await emit('lot', {
      lot_type:
        sqft || acres
          ? (sqft || acres * 43560) > 10890
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre'
          : null,
      lot_length_feet: depth,
      lot_width_feet: width,
      lot_area_sqft: sqft,
      lot_size_acre: acres,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // The assessor reports area by above-ground floor separately from basement
  // and addition areas. Require consecutive, positive floor entries on a
  // single-family site. No finished-area or individual room finish is implied.
  const floors = [a.FLR_1A, a.FLR_2A, a.FLR_3A]
  const stories = floors.filter(integer).length
  if (
    ['1110', '1111', '1112'].includes(text(a.SITE_USE)) &&
    stories &&
    floors.every((v, i) => (i < stories ? integer(v) : !text(v))) &&
    !text(a.ADDN_1A) &&
    !text(a.ADDN_2A)
  ) {
    const structure = { number_of_stories: stories }
    for (const key of 'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'.split(
      ' ',
    ))
      structure[key] = null
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  for (const [i, t] of transfers.entries()) {
    const key = 'sales_history_' + (i + 1)
    await emit(key, { ownership_transfer_date: t.day }, 'sales_history')
    await link('property_has_sales_history', 'property', key)
    if (t.deed) {
      await emit('deed', t.deed)
      await link('sales_history_has_deed', key, 'deed')
      await link('deed_has_file', 'deed', 'file')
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
