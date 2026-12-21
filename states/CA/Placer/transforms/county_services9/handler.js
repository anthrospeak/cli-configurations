const url = 'https://services9.arcgis.com/NENkjkswKTzMfG3A/arcgis/rest/services/County_Parcels_-_Public_View/FeatureServer/0/query'
const text = x => String(x ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const valid = id => typeof id === 'string' && /^\d{3}-\d{3}-\d{3}-\d{3}$/.test(id) && !/^[0-]+$/.test(id)
function query(id) {
  return {
    where: ["Apn='" + id + "'"], outFields: ['*'], f: ['json'],
    outSR: ['4326'], returnGeometry: ['true'], returnCentroid: ['true'],
  }
}

function situs(p) {
  const number = text(p.StreetNum), name = text(p.StreetName), type = text(p.StreetType)
  const dir = text(p.StreetDir)
  const invalid = /\b(?:NO ADDRESS|NO SITUS|NO STREET|UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|TBD|TBA|N A|NA|NONE|NULL|VACANT|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|UNK|UNDETERMINED|VARIOUS|MULTIPLE|PLACEHOLDER|INVALID|TEST|PRIVATE|REDACTED|P O BOX|PO BOX|XXX+)\b/
  const aliases = { WY:'Way', AV:'Ave', BL:'Blvd', RDG:'Rdg' }
  const suffix = aliases[type] ?? 'St Ave Dr Way Ct Pl Blvd Rd Ln Cir Ter Loop Hwy Trl Pkwy Path Plz Aly Sq Row Walk Run Pass Cv'.split(' ').find(t => t.toUpperCase() === type)
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9 '-]+$/.test(name) || !/[A-Z]/.test(name) ||
      invalid.test(name) || /\b(?:APT|STE|SUITE|UNIT|SPACE|BLDG|LOT|N|S|E|W|NW|SW|NE|SE)\b/.test(name) ||
      (dir && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) || (type && !suffix))
    throw invalidSourceRecord;

  // The component columns omit suites and apartments. Reconcile both formatted versions.
  const line = text(p.FormattedSitus1), locality = text(p.FormattedSitus2)
  const unit = / (?:#\s*|(?:APT|UNIT|STE|SUITE|SPACE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const base = unit ? line.slice(0, unit.index) : line
  const city = /^([A-Z][A-Z '-]*) CA(?: (9[0-6]\d{3})(?:-(\d{4}))?)?$/.exec(locality)
  if (!city || invalid.test(city[1]) || text(p.SitusZip) !== (city[2] ?? '') ||
      text(p.SitusAddressFull) !== line + ' ' + locality ||
      (unit && (invalid.test(unit[1]) || /^0+$/.test(unit[1]))))
    throw invalidSourceRecord;
  const pre = [number, dir, name, type].filter(Boolean).join(' ')
  const post = [number, name, type, dir].filter(Boolean).join(' ')
  if (base !== pre && base !== post) throw Error('Unresolved street or unit discrepancy')
  return {
    street_number: number, street_name: name, street_suffix_type: suffix ?? null,
    street_pre_directional_text: dir && base === pre ? dir : null,
    street_post_directional_text: dir && base !== pre ? dir : null,
    unit_identifier: unit?.[1] ?? null, route_number: null,
    city_name: city[1], county_name: 'Placer', state_code: 'CA', country_code: 'US',
    postal_code: city[2] ?? null, plus_four_postal_code: city[3] ?? null,
  }
}

function parcel(data, id) {
  if (!valid(id) || !Array.isArray(data.features) || data.error || data.exceededTransferLimit || !data.features?.length ||
      data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon')
    throw invalidSourceRecord;
  const first = data.features[0]
  // Some polygons are repeated with different ArcGIS object IDs. Compare all other evidence.
  const signature = f => JSON.stringify(f, (k, v) => k === 'ObjectID' || k === 'GlobalID' ? undefined : v)
  if (data.features.some(f => signature(f) !== signature(first))) throw invalidSourceRecord;
  const p = first.attributes
  if (p.Apn !== id || p.FeeParcel !== id.replaceAll('-', '') || p.Asmt !== p.FeeParcel ||
      p.Book !== id.slice(0, 3) || p.BookPage !== id.slice(0, 7) || p.AsmtStatus !== 'A')
    throw invalidSourceRecord;
  return { p, site: situs(p), geometry: first.geometry, centroid: first.centroid }
}

function point(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -122 || x > -119 || y < 38 || y > 40)
    throw Error('Invalid Placer WGS84 coordinate')
  return { latitude: y, longitude: x }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request, q = request?.multiValueQueryString
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.Apn
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'parcel' || request?.url !== url ||
      request.method !== 'GET' || !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => JSON.stringify(q[k]) !== JSON.stringify(expected[k])))
    throw invalidSourceRecord;
  const { p, site, geometry, centroid } = parcel(data, id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, value, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  const use = text(p.UseCodeName)
  const residential = /^SINGLE FAM RES\b/.test(use)
  const usage = residential ? 'Residential' : use === 'SUBURBAN STORE' ? 'RetailStore' : null
  await emit('property', {
    parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null,
    ...(usage && { property_usage_type: usage }),
    ...(usage && p.Structure > 0 && { build_status: 'Improved' }),
    ...(use === 'SINGLE FAM RES, CONDO' && { ownership_estate_type: 'Condominium' }),
    ...(/^VACANT\b/.test(use) && p.Structure === 0 && { build_status: 'VacantLand' }),
  })
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const center = point(centroid.x, centroid.y)
  await emit('location', { ...center, township: null, range: null, section: null, block: null })
  await link('property_has_location', 'property', 'location')
  const shape = { ...center }
  // The schema represents one ring only. Preserve multipart shapes in the source.
  if (geometry.rings.length === 1) {
    const ring = geometry.rings[0]
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1))) throw invalidSourceRecord;
    shape.polygon = ring.map(([x, y]) => point(x, y))
  }
  await emit('geometry', shape)
  await link('parcel_has_geometry', 'parcel', 'geometry')
  const acres = p.Acres > 0 ? p.Acres : p.GisAcres
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres, lot_area_sqft: Math.round(acres * 43560) || null,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null,
      fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
      driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // The collector link targets a year, but there is no roll year or assessment total in this layer.
  if (p.LandValue != null || p.Structure != null) {
    for (const v of [p.LandValue, p.Structure])
      if (v != null && (!Number.isFinite(v) || v < 0)) throw Error('Invalid assessment value')
    await emit('tax', {
      tax_year: null, property_land_amount: p.LandValue ?? null, property_building_amount: p.Structure ?? null,
      period_start_date: null, period_end_date: null, monthly_tax_amount: null,
    })
    await link('property_has_tax', 'property', 'tax')
    if (text(p.Jurisdiction)) {
      const jurisdiction = text(p.Jurisdiction)
      await emit('tax_jurisdiction', {
        jurisdiction_name: jurisdiction, jurisdiction_type: jurisdiction === 'PLACER COUNTY' ? 'County' : null,
      })
      await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
    }
  }
  for (const [field, name] of [['BookPageUrl', 'Assessor map'], ['HistoricalAssrMap', 'Historical assessor map']]) {
    const value = p[field]
    if (!/^https:\/\/placerasrstorage\.blob\.core\.usgovcloudapi\.net\/asr\/ASR\/Maps\/\d{3}\/\d{3}-\d+(?:\.VOIDS)?\.pdf$/i.test(value)) continue
    const key = field === 'BookPageUrl' ? 'file_1' : 'file_2'
    await emit(key, { name, original_url: value, file_format: 'pdf' }, 'file')
    await link('property_has_file', 'property', key)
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
