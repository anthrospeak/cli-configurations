const endpoint =
  'https://gis.yolocounty.gov/ext/rest/services/Public/Parcels_Public/FeatureServer/0/query'
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{9}|9{9})\d{9}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["Name='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
const text = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const feature = data.features[0],
    r = feature.attributes
  if (
    r.Name !== id ||
    !/^\d{12}$/.test(r.Roll_Asmt) ||
    !r.Roll_Asmt.startsWith(id) ||
    (text(r.MPTS_ASMT_NUMBER) && r.MPTS_ASMT_NUMBER !== r.Roll_Asmt)
  )
    throw invalidSourceRecord;
  return feature
}
function site(r) {
  const [number, dir, name, type, unit, city, zip] = [
    r.Situs_StreetNum,
    r.Situs_StreetDirection,
    r.Situs_Street,
    r.Situs_StreetType,
    r.Situs_SpaceApt,
    r.CITY,
    r.ZIP,
  ].map(text)
  const route = /^(?:CR|HWY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    (dir && !/^(N|S|E|W|NW|NE|SE|SW)$/.test(dir)) ||
    !/^[0-9A-Z][0-9A-Z '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+ |\b(?:ST|RD|DR|AVE|LN|PL|CT) \d/.test(name) ||
    /\b(N|E|S|W|NE|NW|SE|SW|APT|STE|SUITE|BLDG|UNIT|PO BOX|BOX|SEC|SPACE|LOT)\b/.test(name) ||
    (type &&
      !/^(?:AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|SQ|ALY|PLZ|PARK|PASS|RUN|ROW)$/.test(
        type,
      )) ||
    (!type &&
      !route &&
      !/^[A-Z][A-Z '.-]+ (?:PARK|WAY|LOOP|PLAZA|CIRCLE|DRIVE|LANE|ROAD|COURT|STREET)$/.test(
        name,
      )) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^(?:0+|\d+-\d+)$/.test(unit))) ||
    !/^[A-Z][A-Z '.-]+$/.test(city) ||
    !/^95\d{3}$/.test(zip) ||
    [name, city, unit].some((s) =>
      /\b(UNINCORPORATED|YOLO COUNTY|NO ADDRESS|NO NAME|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO SITUS|NO STREET|NO CITY|UNKNOWN|UNK|NONE|NULL|NA|VACANT|UNASSIGNED|UNNAMED|UNAVAILABLE|REDACTED|MULTIPLE|VARIOUS|TBD|TEST|X+)\b/.test(
        s,
      ),
    ) ||
    text(r.Situs_Address) !== [number, dir, name, type, unit].filter(Boolean).join(' ')
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: dir || null,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    route_number: route?.[1] || null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    state_code: 'CA',
    county_name: 'Yolo',
    country_code: 'US',
  }
}
function property(r, legal) {
  const p = {
    parcel_identifier: r.Name,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  const use = text(r.LU_Descr)
  if (
    /^(SINGLE FAMILY RESIDENCE|SFR \(NON-CONFORMING\)|RURAL RES - 1 RES|CONDOMINIUM UNIT|1 DUPLEX-1 BLDG)$/.test(
      use,
    )
  ) {
    p.property_usage_type = 'Residential'
    if (use === 'CONDOMINIUM UNIT') p.property_type = 'Unit'
    if (use === '1 DUPLEX-1 BLDG') {
      p.structure_form = 'Duplex'
      p.number_of_units = 2
    }
    if (
      /^(SINGLE FAMILY RESIDENCE|SFR \(NON-CONFORMING\)|1 DUPLEX-1 BLDG|CONDOMINIUM UNIT)$/.test(
        use,
      )
    )
      p.build_status = 'Improved'
  } else if (/^RANGE - /.test(use)) p.property_usage_type = 'Rangeland'
  else if (/^ROW CROP\b/.test(use)) p.property_usage_type = 'Agricultural'
  else if (/^(PRUNES|ALMONDS|WALNUTS)$/.test(use)) p.property_usage_type = 'OrchardGroves'
  else if (use === 'WAREHOUSING') p.property_usage_type = 'Warehouse'
  else if (use === 'LIGHT MFG AND WAREHOUSING') p.property_usage_type = 'Industrial'
  else if (use === 'VAC R-1 UNDEVELOPED' || /^RURAL H\.S\. .* - VAC$/.test(use)) {
    // Suppress a stale vacancy classification if the roll also values a structure.
    if (amount(r.Roll_Structure) === 0) p.build_status = 'VacantLand'
    p.property_usage_type = 'Residential'
  }
  const subdivision =
    /^\*?\s*(?:SD\d+\s+|\d+\s+)?([A-Z][A-Z .\d#'-]+?)\s+(?:BLK|BLOCK|L|LOT)\s+[A-Z0-9]+\b/.exec(
      text(legal),
    )
  if (subdivision && !/^(COC|PCL MAP|LEGAL DESC)\b/.test(subdivision[1]))
    p.subdivision = subdivision[1]
  return p
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 38 ||
    latitude > 39.2 ||
    longitude < -122.6 ||
    longitude > -121.3
  )
    throw invalidSourceRecord;
  return { longitude, latitude }
}
function amount(v) {
  if (!text(v)) return null
  if (!/^\d+$/.test(text(v)) || !Number.isSafeInteger(Number(v))) throw Error('Invalid roll amount')
  return Number(v)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const id = /^Name='(\d{9})'$/.exec(q?.where?.[0])?.[1],
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== endpoint ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id)
  )
    throw invalidSourceRecord;
  const feature = parcel(JSON.parse(await readCapture('parcel')), id),
    r = feature.attributes,
    address = site(r)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, data, relation = name, origin = 'property') {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, 'source_http_request')
    if (name !== 'property') await link(origin + '_has_' + relation, origin, name)
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  const legal = r.Roll_AsmtDescription?.trim()
  await emit('property', property(r, legal))
  await emit('parcel', { parcel_identifier: r.Name })
  await emit('normalized_address', address, 'address')
  const rings = feature.geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw invalidSourceRecord;
  // The schema cannot express holes or multipart features. Keep those geometries in the source.
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      ring[0][0] !== ring[ring.length - 1][0] ||
      ring[0][1] !== ring[ring.length - 1][1]
    )
      throw invalidSourceRecord;
    await emit('geometry', { polygon: ring.map(([x, y]) => point(x, y)) }, 'geometry', 'parcel')
  }
  const desc = text(legal),
    lot = text(r.LOT),
    stated = /\b(?:LOT|L) ([A-Z0-9]+)\b/.exec(desc)?.[1]
  if (lot && stated && lot !== stated) throw invalidSourceRecord;
  await emit('location', {
    ...point(feature.centroid.x, feature.centroid.y),
    township: null,
    section: null,
    range: null,
    block: /\b(?:BLK|BLOCK) ([A-Z0-9]+)\b/.exec(desc)?.[1] || null,
    lot: lot || stated || null,
  })
  // Prefer deed area over rounded roll acreage and cartographic estimates.
  const acres = [r.Deed_Acres, r.Roll_Acres, r.GIS_Acres].find((x) => Number.isFinite(x) && x > 0)
  if (acres)
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
  const land = amount(r.Roll_Land),
    building = amount(r.Roll_Structure)
  if (land !== null || building !== null)
    await emit('tax', {
      tax_year: null,
      property_land_amount: land,
      property_building_amount: building,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    })
  if (text(r.Hyperlink)) {
    if (
      !/^\d{3}-\d{2,3}[A-Z]?$/.test(r.MAP_PAGE) ||
      r.Hyperlink !==
        'https://gisportal.yolocounty.org/AssessorMaps/' +
          r.MAP_PAGE.slice(0, 3) +
          '/' +
          r.MAP_PAGE +
          '.pdf'
    )
      throw Error('Conflicting assessor map')
    await emit('file', {
      name: 'Yolo County assessor map ' + r.MAP_PAGE,
      file_format: 'pdf',
      original_url: r.Hyperlink,
    })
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
