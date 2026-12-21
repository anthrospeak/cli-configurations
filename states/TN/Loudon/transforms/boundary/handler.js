// Tennessee Comptroller, Division of Property Assessments, Public Use service.
// Noncommercial graphical reference only. Preserve GISLINK including padding.
const url = 'https://services1.arcgis.com/YuVBSS7Y1of2Qud1/arcgis/rest/services/Tennessee_Property_Boundaries_Public_Use/FeatureServer/0/query'
const fields = 'COUNTY_ID,COUNTY_NAME,GISLINK,PARCELID,CMAP,GP,PARCEL,ADDRESS,DEEDAC,SUBDIV,LOT,PARCEL_TYPE'
const valid = id => typeof id === 'string' && /^053(?!000)\d{3}[ A-Z] [ A-Z] (?!00000)\d{5}$/.test(id)
const query = id => ({
  where: [`COUNTY_ID=53 AND GISLINK='${id}'`],
  outFields: [fields], returnGeometry: ['true'], outSR: ['4326'], f: ['json'],
})
function parcel(data, id) {
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features) ||
      data.features.length !== 1) return null
  const p = data.features[0]?.attributes
  if (!p || p.GISLINK !== id || p.COUNTY_ID !== 53 || p.COUNTY_NAME !== 'Loudon' ||
      Object.keys(p).length !== fields.split(',').length ||
      !fields.split(',').every(key => Object.hasOwn(p, key)) ||
      typeof p.CMAP !== 'string' || (p.GP != null && typeof p.GP !== 'string') ||
      p.CMAP.trim() !== id.slice(3, 7).trim() || (p.GP ?? '').trim() !== id[8].trim() ||
      p.PARCEL !== id.slice(10, 13) + '.' + id.slice(13) ||
      typeof p.PARCELID !== 'string' || !/^053 .{12} 000 20\d{2}$/.test(p.PARCELID) ||
      p.PARCELID.slice(4, 16) !== id.slice(3)) return null
  return p
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|ALL|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Tpke Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    TURNPIKE: 'Tpke',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    (type && /(?:^| )(?:RD|DR|BLVD|AVE|CT|LN|ST|ROAD|DRIVE|AVENUE|LANE|STREET)$/.test(name)) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;

  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Loudon',
  }
}


const invalidSourceRecord = Symbol('invalid')
export async function handler(ctx) {
  const archive = ctx.input?.captures
  if (!Array.isArray(archive?.captures)) return ctx.block('UNSUPPORTED_CAPTURE_FORMAT')
  const [c] = archive.captures
  if (archive.captures.length !== 1 || c?.name !== 'boundary') return ctx.reject('INVALID_CAPTURE')
  const doc = ctx.input.capture_documents?.boundary
  if (!doc) return ctx.block('EMBED_CAPTURES_REQUIRED')
  const req = c.request
  const q = req?.multiValueQueryString
  const id = /^COUNTY_ID=53 AND GISLINK='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (!valid(id) || (archive.request_identifier != null && archive.request_identifier !== id) ||
      req.url !== url || req.method !== 'GET' || Object.keys(req).length !== 3 ||
      Object.keys(q).length !== 5 || Object.entries(query(id)).some(([k,v]) =>
        !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    return ctx.reject('INVALID_PARCEL_REQUEST')
  const href = url + '?' + Object.entries(query(id)).map(([name, values]) =>
    name + '=' + encodeURIComponent(values[0]).replaceAll("'", '%27').replaceAll('%20', '+')
  ).join('&')
  if (archive.sourceUrl !== href) return ctx.reject('INVALID_SOURCE_URL')
  let data
  try {
    data = JSON.parse(ctx.readCaptureBytes('boundary').toString())
  } catch (e) {
    if (e instanceof SyntaxError) return ctx.reject('INVALID_CAPTURE_JSON')
    throw e
  }
  const p = parcel(data, id)
  if (!p) return ctx.reject('CONFLICTING_PARCEL')
  if (typeof p.ADDRESS !== 'string' || /[\r\n]/.test(p.ADDRESS)) return ctx.reject('MISSING_SITUS')
  // The situs prints the house number last. The state dataset supplies no city or ZIP.
  const match = /^([A-Z].*) ([1-9]\d{0,5}[A-Z]?)$/.exec(clean(p.ADDRESS))
  if (!match || /\b(?:HWY|HIGHWAY|ROUTE)$/.test(match[1])) return ctx.reject('UNNUMBERED_SITUS')
  let site
  try {
    site = siteOf({street: match[2] + ' ' + match[1], state: 'TN', zip: null})
  } catch (e) {
    if (e === invalidSourceRecord) return ctx.reject('INVALID_SITUS')
    throw e
  }
  const rings = data.features[0].geometry?.rings
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(rings) || !rings.length || rings.some(r => !Array.isArray(r) || r.length < 4 ||
        r.some(pt => !Array.isArray(pt) || pt.length !== 2 || !pt.every(Number.isFinite) ||
          pt[0] < -84.65 || pt[0] > -83.85 || pt[1] < 35.5 || pt[1] > 36.1) ||
        r[0].join() !== r.at(-1).join())) return ctx.reject('INVALID_GEOMETRY')
  if ((p.DEEDAC != null && (!Number.isFinite(p.DEEDAC) || p.DEEDAC < 0)) ||
      [p.SUBDIV,p.LOT].some(x => x != null && typeof x !== 'string'))
    return ctx.reject('INVALID_PARCEL_FIELDS')
  const property = {parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null}
  if (clean(p.SUBDIV) && !invalid.test(clean(p.SUBDIV))) property.subdivision = p.SUBDIV.trim()
  const lot = /^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(clean(p.LOT)) && !invalid.test(clean(p.LOT)) ? p.LOT.trim() : null
  const trace = (key,entity,field) => ctx.map('boundary',['features',0,'attributes',key],{entity,field})
  trace('GISLINK','property','parcel_identifier')
  trace('GISLINK','parcel','parcel_identifier')
  trace('COUNTY_NAME','normalized_address','county_name')
  for (const key of ['street_number','street_name','street_suffix_type','street_pre_directional_text',
    'street_post_directional_text','unit_identifier','route_number']) {
    if (site[key]) trace('ADDRESS','normalized_address',key)
  }
  if (property.subdivision) trace('SUBDIV','property','subdivision')
  if (lot) trace('LOT','location','lot')
  if (p.DEEDAC > 0) for (const field of ['lot_size_acre','lot_area_sqft','lot_type']) trace('DEEDAC','lot',field)
  const { writeJson, writeRelationship } = ctx
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }

  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document','source_http_request',doc)
  await emit('normalized_address', site)
  await emit('property', property)
  await link('property_has_address','property','normalized_address')
  await emit('location',{township:null,range:null,section:null,block:null,lot})
  await link('property_has_location','property','location')
  await emit('file', {
    name: 'Tennessee Comptroller, Division of Property Assessments, Loudon County boundaries (graphical reference)',
    original_url: href,
  })
  await link('property_has_file','property','file')
  await emit('parcel',{parcel_identifier:id})
  await link('property_has_parcel','property','parcel')
  // ArcGIS polygons use clockwise exteriors. Preserve every exterior as
  // its own geometry. An interior ring cannot be represented as a parcel.
  const clockwise = (ring) => {
    const [x0, y0] = ring[0]
    let twiceArea = 0
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = ring[i - 1],
        [nx, ny] = ring[i]
      twiceArea += (x - x0) * (ny - y0) - (nx - x0) * (y - y0)
    }
    return twiceArea < 0
  }
  if (rings.every(clockwise)) {
    for (const [index, ring] of rings.entries()) {
      const name = 'geometry_' + index
      await emit(
        'geometry',
        { polygon: ring.map(([longitude, latitude]) => ({ latitude, longitude })) },
        name,
      )
      await link('parcel_has_geometry', 'parcel', name)
    }
  }
  const acres = p.DEEDAC
  if (Number.isFinite(acres) && acres > 0) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: Math.round(acres * 43560),
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    lot.lot_size_acre = acres
    lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
}
