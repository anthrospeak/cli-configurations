const url = 'https://services.arcgis.com/Tbke9ca9DhtF4VIx/arcgis/rest/services/Rockdale_County_Parcels/FeatureServer/38/query'

// The layer also contains utility customer and location IDs. Request only parcel evidence.
const fields = `
  OBJECTID_1 OBJECTID PARCEL_NO Ma3 Ad1 Se2 Pa4 Map realkey GlobalID
  Address Road_name St_Type BOA_Addres ZiipCode Parcel_Cit subdiv CensusTrac
  Acreage Calc_Ac Yr_Built Valuation Fair_Marke tax_Dist tax_DESCR Tax_Year
  County_Zon City_Zonin County_Lan City_Land_ County_Z_1 City_Zon_1 City_Zon_2
  Composite_ Composite1 Sec_Cnty_Z Sec_Cnty_L Tert_Cnty_ Quat_Cnty_ Tert_Cnty1
  Sec_City_Z Sec_City_L Sec_Compos Tert_Compo Quat_Cnty1 Tert_City_ Tert_City1
  Municipal Annexation CdeEnfZone RC_Owned Conservati Agricultur FLUM_Chang
  Vacant Imps IBCC_Occ_C Urban_Vill Moratorium Streetligh StreetLi_1
  Point_X Point_Y Longitude Latitude Shape__Area Shape__Length
`.trim().split(/\s+/)

function publicParcel(data) {
  const attributes = data.features?.[0]?.attributes
  const restricted = /\b(?:confidential|suppress(?:ed)?|withheld|redacted|protected|restricted|exempt from disclosure|do not (?:publish|display|disclose)|non[- ]?public|masked)\b/i
  const names = new Set(data.fields?.map(field => field.name))
  return attributes && Object.keys(attributes).length === fields.length &&
    data.fields?.length === fields.length && fields.every(key =>
      names.has(key) && Object.hasOwn(attributes, key) && !restricted.test(attributes[key]))
}

const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const placeholder = /\b(?:UNKNOWN|UNAVAILABLE|UNASSIGNED|UNADDRESSED|UNNAMED|UNDEFINED|TBD|UNK|N A|NA|NULL|NONE|VACANT|VARIOUS|MULTIPLE|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|UNINCORPORATED)\b/

function site(a) {
  const number = clean(a.Address), road = clean(a.Road_name), type = clean(a.St_Type)
  const city = clean(a.Parcel_Cit), zip = clean(a.ZiipCode)
  const full = clean(a.BOA_Addres)
  const base = [number, road, type].filter(Boolean).join(' ')
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9 .'-]+$/.test(road) ||
      !/[A-Z]/.test(road) || /\b(?:APT|UNIT|STE|SUITE|PO BOX|P O BOX|LOT)\b/.test(road) ||
      !/^[A-Z]*$/.test(type) || !/^[A-Z][A-Z .'-]+$/.test(city) ||
      !/^3\d{4}(-\d{4})?$/.test(zip) || placeholder.test(full + ' ' + city) ||
      (full !== base && !full.startsWith(base + ' ')))
    throw invalidSourceRecord;

  // BOA_Addres gives the quadrant after the structured street components.
  const tail = /^(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9][A-Z0-9-]*))?$/.exec(full.slice(base.length))
  if (!tail) throw Error('Ambiguous direction or unit')
  const parts = road.split(' ')
  const pre = parts.length > 1 && /^(N|S|E|W|NE|NW|SE|SW)$/.test(parts[0]) ? parts.shift() : null
  if (!/[A-Z]/.test(parts.join(' '))) throw Error('Missing street name')
  return {
    country_code: 'US', state_code: 'GA', county_name: 'Rockdale',
    city_name: city, postal_code: zip.slice(0, 5), plus_four_postal_code: zip.slice(6) || null,
    street_number: number, street_name: parts.join(' '),
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre, street_post_directional_text: tail[1] || null,
    unit_identifier: tail[2] || null, route_number: null,
  }
}

function boundary(feature) {
  const rings = feature.geometry?.rings, ring = rings?.[0]
  const { Longitude: x, Latitude: y } = feature.attributes
  if (!Number.isFinite(x) || !Number.isFinite(y) || rings?.length !== 1 ||
      !Array.isArray(ring) || ring.length < 4 ||
      ring.some(([lon, lat]) => !Number.isFinite(lon) || !Number.isFinite(lat) ||
        Math.abs(lon) > 180 || Math.abs(lat) > 90) ||
      ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
    throw invalidSourceRecord;
  let inside = false
  for (let i = 1; i < ring.length; i++) {
    const [a, b] = ring[i - 1], [c, d] = ring[i]
    if ((b > y) !== (d > y) && x < a + (y - b) * (c - a) / (d - b)) inside = !inside
  }
  if (!inside) throw Error('Parcel point outside boundary')
  return ring.map(([longitude, latitude]) => ({ longitude, latitude }))
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  if (captures.length !== 1 || captures[0].name !== 'parcel' ||
      request?.method !== 'GET' || request.url !== url)
    throw invalidSourceRecord;
  const data = JSON.parse(readCaptureBytes('parcel').toString())
  const feature = data.features?.[0], a = feature?.attributes, id = a?.PARCEL_NO
  const q = request.multiValueQueryString
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon' ||
      typeof id !== 'string' || !/^[0-9A-Z]{10}$/.test(id) ||
      !publicParcel(data) || q?.outFields?.length !== 1 || q.outFields[0] !== fields.join(',') ||
      q?.where?.length !== 1 || q.where[0] !== "PARCEL_NO='" + id + "'" ||
      [a.Ma3, a.Ad1, a.Se2, a.Pa4].join('') !== id)
    throw invalidSourceRecord;

  const address = site(a), polygon = boundary(feature)
  const point = { longitude: a.Longitude, latitude: a.Latitude }
  const property = {
    parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null,
  }
  const year = clean(a.Yr_Built), subdivision = clean(a.subdiv)
  if (/^(?:1[6-9]|20)\d\d$/.test(year)) property.property_structure_built_year = Number(year)
  if (subdivision && subdivision !== '0' && !placeholder.test(subdivision))
    property.subdivision = subdivision
  const zoning = [...new Set([a.County_Zon, a.City_Zonin, a.Composite_].map(clean).filter(Boolean))]
  if (zoning.length > 1) throw Error('Conflicting zoning codes')
  if (zoning.length && !placeholder.test(zoning[0])) property.zoning = zoning[0]

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  const source = 'source_http_request'
  await writeJson(source, request)
  const doc = input.capture_documents?.parcel
  if (doc) await link('source_http_request_has_source_document', source, doc)
  async function entity(type, fields, name = type) {
    await writeJson(name, fields)
    await link(type + '_has_source_http_request', name, source)
  }
  await entity('property', property)
  await entity('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await entity('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', { ...point, lot: null, block: null, section: null, township: null, range: null })
  await link('property_has_location', 'property', 'location')
  await entity('geometry', point, 'geometry_point')
  await link('normalized_address_has_geometry', 'normalized_address', 'geometry_point')
  await entity('geometry', { polygon }, 'geometry_boundary')
  await link('parcel_has_geometry', 'parcel', 'geometry_boundary')

  // Acreage is the reported lot size. Calc_Ac is a separate cartographic measurement.
  if (Number.isFinite(a.Acreage) && a.Acreage > 0) {
    await entity('lot', {
      lot_type: a.Acreage > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_size_acre: a.Acreage, lot_area_sqft: Math.round(a.Acreage * 43560),
      lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null,
      fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
      driveway_condition: null, lot_condition_issues: null,
    })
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
