const clean = value => (value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|N\/A|T B D|NOT AVAILABLE|NOT PROVIDED|NO SITUS|UNNAMED|UNASSIGNED|UNDETERMINED|INVALID|NA|N A|NOT ASSIGNED|NO ADDRESS|NO NAME|NO STREET|UNAVAILABLE|REDACTED|VACANT|TBD|PENDING|NONE|NULL|UNK|VARIOUS|MULTIPLE|TEST|MISSING|UNADDRESSED)\b|^X+$/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes = 'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(' ')
function suffixOf(type) {
  return suffixes.find(t => t.toUpperCase() === type) ||
    ({STREET:'St', ROAD:'Rd', AVENUE:'Ave', BOULEVARD:'Blvd', DRIVE:'Dr', LANE:'Ln',
      COURT:'Ct', PLACE:'Pl', HIGHWAY:'Hwy', PARKWAY:'Pkwy', CIRCLE:'Cir', TRAIL:'Trl'})[type]
}
function address(number, pre, name, type, post, unit, city, zip) {
  const suffix = suffixOf(type)
  const route = /^(?:(?:US|STATE|ID) )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}/.test(number) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:UNIT|SUITE|STE|APT|APARTMENT|BLDG|LOT|TRLR|BOX|AND|N|E|S|W|NW|NE|SE|SW)\b/.test(name) ||
      [name, unit, city].some(x => invalid.test(x.replaceAll('.', ''))) ||
      (pre && !direction.test(pre)) || (post && !direction.test(post)) ||
      (type && !suffix) || (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(?:0+|APT|UNIT|SUITE|STE|BLDG)$/.test(unit))) ||
      !/^[A-Z][A-Z '-]+$/.test(city) || !/^83[67]\d\d(?:-\d{4})?$/.test(zip))
    throw invalidSourceRecord;
  return {
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix || null, street_post_directional_text: post || null,
    route_number: route?.[1] || null, unit_identifier: unit || null,
    city_name: city, state_code: 'ID', county_name: 'Ada', country_code: 'US',
    postal_code: zip.slice(0, 5), plus_four_postal_code: zip.slice(6) === '0000' ? null : zip.slice(6) || null,
  }
}

// Ada County Assessor, Parcel Boundaries. Attribute definitions in GISUserGuide_PUBLICac.pdf, p. 4.
const endpoint = 'https://services2.arcgis.com/dgGjZc6xAH5m5JyP/arcgis/rest/services/Parcels/FeatureServer/5/query'
// AdaCountyGIS item c3c3a02008e7433a860938d693eba7b0 (CC0). Only request the fields used here.
const fields = [
  'OBJECTID', 'PARCEL', 'PROPYEAR', 'PROPCODE', 'ADDRESS', 'PROPADDNUM', 'PROPPREDIR',
  'PROPSTNM', 'PROPSTTYPE', 'PROPPOST', 'PROPUNIT', 'PROPUNUM', 'CITY_STATE',
  'LEGAL1', 'LEGAL2', 'LEGAL3', 'LEGAL4', 'LEGAL5', 'ZONING', 'TOTALVALUE',
  'HOMEEXEMPT', 'ACRES', 'SECTION', 'SUBNM',
]
function query(id) {
  if (typeof id !== 'string' || !/^[A-Z](?!0{10}$)\d{10}$/.test(id)) throw invalidSourceRecord;
  return {where:["PARCEL='" + id + "'"], outFields:[fields.join(',')], returnGeometry:['true'], outSR:['4326'], f:['json']}
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length ||
      data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326)
    throw invalidSourceRecord;
  if (!Array.isArray(data.fields) || data.fields.length !== fields.length ||
      data.fields.some(field => !fields.includes(field?.name)) ||
      Object.keys(data.fieldAliases || {}).some(key => !fields.includes(key)))
    throw invalidSourceRecord
  const a = data.features[0].attributes, ids = new Set()
  // Condo interests can span separate mapped footprints, e.g. dwelling and garage.
  // All non-geometric attributes must establish exactly one parcel assessment.
  for (const {attributes:b} of data.features) {
    if (!b || Object.keys(b).length !== fields.length || !fields.every(key => Object.hasOwn(b, key)))
      throw invalidSourceRecord
    if (!Number.isSafeInteger(b.OBJECTID) || ids.has(b.OBJECTID) ||
        fields.some(k => k !== 'OBJECTID' && a[k] !== b[k]))
      throw invalidSourceRecord;
    ids.add(b.OBJECTID)
  }
  const parts = [a.PROPADDNUM,a.PROPPREDIR,a.PROPSTNM,a.PROPSTTYPE,a.PROPPOST,a.PROPUNIT,a.PROPUNUM].map(clean)
  const place = /^([A-Z '-]+),\s*ID (\d{5}(?:-\d{4})?)$/.exec(clean(a.CITY_STATE))
  if (!place || parts.filter(Boolean).join(' ') !== clean(a.ADDRESS) || Boolean(parts[5]) !== Boolean(parts[6]) ||
      (parts[5] && !/^(?:APT|UNIT|STE|SUITE|#|SPC|BLDG)$/.test(parts[5])))
    throw invalidSourceRecord;
  const site = address(...parts.slice(0,5), parts[6], place[1], place[2])
  return {a, site}
}
function assessment(a) {
  if (!Number.isInteger(a.PROPYEAR) || a.PROPYEAR < 1900 || a.PROPYEAR > new Date().getUTCFullYear() + 1 ||
      !Number.isSafeInteger(a.TOTALVALUE) || a.TOTALVALUE < 0 ||
      (a.HOMEEXEMPT != null && (!Number.isSafeInteger(a.HOMEEXEMPT) || Math.abs(a.HOMEEXEMPT) > a.TOTALVALUE)))
    throw invalidSourceRecord;
  return {tax_year:a.PROPYEAR, property_assessed_value_amount:a.TOTALVALUE, property_building_amount:null,
    monthly_tax_amount:null, period_start_date:null, period_end_date:null}
}

function checkRequest(capture, name, expected) {
  const req = capture?.request, q = req?.multiValueQueryString
  if (capture?.name !== name || req?.url !== endpoint || req.method !== 'GET' || req.body != null ||
      !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
}
async function writer({input, writeJson, writeRelationship}, capture, title) {
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_' + to})
  async function entity(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const doc = input.capture_documents?.[capture.name]
  if (!doc) throw Error('Missing embedded document')
  await writeJson('source_http_request', capture.request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  const queryString = Object.entries(capture.request.multiValueQueryString)
    .map(([key, values]) => key + '=' + encodeURIComponent(values[0]).replaceAll("'", '%27').replaceAll('*','%2A')).join('&')
  await entity('file', {name:title, original_url:endpoint + '?' + queryString})
  return {entity, link}
}

async function mapPreparedRecord(ctx) {
  const captures = ctx.input.captures.captures
  if (captures.length !== 1) throw invalidSourceRecord;
  const data = JSON.parse(await ctx.readCapture('parcel'))
  const {a, site} = parcel(data)
  const requested = ctx.input.captures.request_identifier
  if (requested != null && requested !== a.PARCEL) throw invalidSourceRecord;
  checkRequest(captures[0], 'parcel', query(a.PARCEL))
  const {entity,link} = await writer(ctx, captures[0], 'Ada County parcel assessment ' + a.PARCEL)
  const legal = [a.LEGAL1,a.LEGAL2,a.LEGAL3,a.LEGAL4,a.LEGAL5].map(x => (x ?? '').trim()).filter(Boolean).join(' ')
  const condo = /^UNITS? /.test(legal) && /\bCONDO(?:MINIUM)?S?\b/.test(legal)
  const property = {
    parcel_identifier:a.PARCEL, property_legal_description_text:legal || null,
    // A legal condo unit is not necessarily a postal unit (individually numbered sites).
    property_type:condo ? (site.unit_identifier ? 'Unit' : 'Condominium') : a.PROPCODE === 'M' ? 'ManufacturedHome' : 'LandParcel',
    ownership_estate_type:condo && site.unit_identifier ? 'Condominium' : undefined,
    property_usage_type:({R:'Residential', C:'Commercial', F:'Agricultural'})[a.PROPCODE],
    zoning:clean(a.ZONING) || undefined, subdivision:clean(a.SUBNM) || undefined,
  }
  await entity('property',property)
  await link('property_has_address','property',await entity('normalized_address',site))
  await link('property_has_file','property','file')
  const trs = /^(\d+[NS])(\d+[EW])(0?[1-9]|[12]\d|3[0-6])$/.exec(clean(a.SECTION))
  const lot = /^LOT ([A-Z0-9-]+) BLK\b/.exec(legal)?.[1] || /^LOTS (\d+ TO \d+) INC BLK\b/.exec(legal)?.[1]
  const block = /\bBLK (\w+)\b/.exec(legal)?.[1]
  if (trs || lot || block)
    await link('property_has_location','property',await entity('location',{
      township:trs?.[1] || null, range:trs?.[2] || null, section:trs?.[3] || null, block:block || null, lot:lot || null,
    }))
  await link('property_has_tax','property',await entity('tax',assessment(a)))

  await link('property_has_parcel','property',await entity('parcel',{parcel_identifier:a.PARCEL}))
  let index = 0
  for (const feature of data.features) {
    // The schema can represent simple polygons, not holes. Keep complex rings in the capture.
    const rings = feature.geometry?.rings
    if (!Array.isArray(rings) || rings.length !== 1) continue
    const ring = rings[0]
    if (ring.length < 4 || ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      throw invalidSourceRecord;
    const polygon = ring.map(([longitude,latitude]) => {
      if (!Number.isFinite(longitude) || !Number.isFinite(latitude) ||
          longitude < -117 || longitude > -115 || latitude < 43 || latitude > 44)
        throw invalidSourceRecord;
      return {longitude,latitude}
    })
    await link('parcel_has_geometry','parcel',await entity('geometry',{polygon},'geometry_' + ++index))
  }
  if (Number.isFinite(a.ACRES) && a.ACRES > 0) {
    await link('property_has_lot','property',await entity('lot',{
      lot_size_acre:a.ACRES, lot_area_sqft:Math.round(a.ACRES * 43560),
      lot_type:a.ACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet:null, lot_width_feet:null, landscaping_features:null, view:null, fencing_type:null,
      fence_height:null, fence_length:null, driveway_material:null, driveway_condition:null, lot_condition_issues:null,
    }))
  }
  if (a.HOMEEXEMPT) {
    await link('tax_has_tax_jurisdiction','tax',await entity('tax_jurisdiction',{
      jurisdiction_type:'County',jurisdiction_name:'Ada County',
    }))
    await link('tax_jurisdiction_has_tax_exemption','tax_jurisdiction',await entity('tax_exemption',{
      tax_year:a.PROPYEAR, exemption_type:'Homestead', exemption_value:Math.abs(a.HOMEEXEMPT),
    }))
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
