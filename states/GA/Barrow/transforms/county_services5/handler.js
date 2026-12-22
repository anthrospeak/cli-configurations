const base =
  'https://services5.arcgis.com/OVFGXfRTCVcPwl55/arcgis/rest/services/BarrowParcelswOwner_Project/FeatureServer/'
function canonical(s) {
  const long = {
    CREEK: 'CRK',
    COVE: 'CV',
    DRIVE: 'DR',
    LANE: 'LN',
    PLACE: 'PL',
    ROAD: 'RD',
    STREET: 'ST',
    WAY: 'WAY',
    COURT: 'CT',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    TRAIL: 'TRL',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
  }
  return String(s ?? '')
    .toUpperCase()
    .replace(/[.,]/g, '')
    .trim()
    .split(/\s+/)
    .map((p) => long[p] || p)
    .join(' ')
}

function mailingAddress(street, city, state, zip) {
  const parts = canonical(street).split(' ')
  const number = parts.shift()
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(?:APT|UNIT|STE|SUITE)\b|#/.test(canonical(street))
  )
    throw invalidSourceRecord;
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(parts[0]) && parts.length > 2 ? parts.shift() : null
  const post = dir.test(parts.at(-1)) && parts.length > 2 ? parts.pop() : null
  const suffix =
    parts.length > 1 &&
    'Dr Crk Ln Pl Rd St Way Ct Cir Ave Trl Blvd Pkwy Hwy Cv Pass Pt Ter Path Bnd Rdg Vw Grv Run Loop Trce Sq'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix && parts.length > 1) parts.pop()
  return {
    country_code: 'US',
    state_code: state,
    city_name: city.trim().toUpperCase(),
    postal_code: String(zip).slice(0, 5),
    plus_four_postal_code: String(zip).match(/-(\d{4})$/)?.[1] ?? null,
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: null,
  }
}

function person(raw) {
  const words = raw
    .trim()
    .replace(/\./g, '')
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .split(/\s+/)
  if (
    words.length < 2 ||
    words.length > 4 ||
    words.some((p) => !/^[A-Z][a-z'-]*$/.test(p)) ||
    /\b(?:AND|ET AL|JR|SR|III|ESTATE|TRUST|TRUSTEE|LIVING|HEIRS|LLC|INC)\b/i.test(raw)
  )
    return null
  const last_name = words.shift()
  return {
    first_name: words.shift(),
    last_name,
    middle_name: words.join(' ') || null,
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const placeholder =
  /\b(?:TBD|UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDEFINED|VACANT|NONE|N\/A|NULL|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|UNK)\b/
function site(a) {
  const name = [a.St_PreDir, a.St_PreTyp, a.St_Name, a.St_PosTyp, a.St_PosDir]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const city = clean(a.Post_Comm),
    unit = clean(a.Unit),
    suffix = clean(a.St_PosTyp)
  const street = [clean(a.St_PreTyp), clean(a.St_Name)].filter(Boolean).join(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)?$/
  if (
    a.Country !== 'US' ||
    a.State !== 'GA' ||
    a.County !== 'Barrow' ||
    !Number.isInteger(a.Add_Number) ||
    a.Add_Number <= 0 ||
    !clean(a.St_Name) ||
    !/^[A-Z0-9 .'-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    !city ||
    !/^[A-Z][A-Z .'-]*$/.test(city) ||
    city === 'UNINCORPORATED' ||
    placeholder.test([name, city, unit].join(' ')) ||
    /\b(?:APT|UNIT|SUITE|STE)\b|#/.test(street) ||
    !/^3\d{4}$/.test(a.Post_Code) ||
    !dir.test(clean(a.St_PreDir)) ||
    !dir.test(clean(a.St_PosDir)) ||
    clean(a.StrFullNam) !== name ||
    clean(a.StrFullAdd) !== a.Add_Number + ' ' + name ||
    [
      a.Building,
      a.Floor,
      a.Room,
      a.Seat,
      a.AddNum_Pre,
      a.AddNum_Suf,
      a.St_PreMod,
      a.St_PreSep,
      a.St_PosMod,
      a.Addtl_Loc,
    ].some((v) => clean(v)) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (!unit && clean(a.UnitType))
  )
    throw invalidSourceRecord;
  const addr = {
    country_code: a.Country,
    county_name: a.County,
    state_code: a.State,
    city_name: city,
    postal_code: a.Post_Code,
    plus_four_postal_code: null,
    street_number: String(a.Add_Number),
    street_name: street,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: clean(a.St_PreDir) || null,
    street_post_directional_text: clean(a.St_PosDir) || null,
    route_number: null,
    unit_identifier: unit || null,
  }
  const muni = clean(a.Inc_Muni)
  if (muni && muni !== 'UNINCORPORATED' && !placeholder.test(muni)) addr.municipality_name = muni
  return addr
}
// Shape__Area is in Web Mercator. Integrate each WGS84 polygon edge on
// the ellipsoid instead of treating projected square metres as ground area.
function squareFeet(ring) {
  const rad = Math.PI / 180,
    e2 = 0.0066943799901413165,
    e = Math.sqrt(e2)
  const strip = (lat) => {
    const s = Math.sin(lat * rad)
    return (s / (1 - e2 * s * s) + Math.atanh(e * s) / e) / 2
  }
  const origin = strip(ring[0][1])
  let sum = 0
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i - 1],
      [u, v] = ring[i]
    sum += (u - x) * rad * ((strip(y) + strip(v)) / 2 - origin)
  }
  return (Math.abs(sum) * 6378137 ** 2 * (1 - e2)) / 0.3048 ** 2
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  async function source(name) {
    const c = input.captures.captures.find((c) => c.name === name)
    if (!c) throw Error('Missing ' + name)
    const req = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(req, c.request)
    const doc = input.capture_documents?.[name]
    if (doc) await link('source_http_request_has_source_document', req, doc)
    return req
  }
  async function entity(type, data, req, index = '') {
    const name = type + index
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, req)
    return name
  }

  if (input.captures.captures.length !== 3) throw invalidSourceRecord;
  let parcel_identifier
  async function feature(name, layer, field) {
    const req = input.captures.captures.find((c) => c.name === name)?.request
    const data = JSON.parse(readCaptureBytes(name).toString())
    const row = data.features?.[0],
      id = row?.attributes?.[field],
      q = req?.multiValueQueryString
    if (
      data.error ||
      data.exceededTransferLimit ||
      data.features?.length !== 1 ||
      typeof id !== 'string' ||
      !/^([A-Z0-9]{2,6}) +([A-Z0-9]{2,8}(?:\.\d+)?)$/.test(id) ||
      (parcel_identifier && id !== parcel_identifier) ||
      req?.method !== 'GET' ||
      req.url !== base + layer + '/query' ||
      q?.where?.length !== 1 ||
      q.where[0] !== field + "='" + id + "'" ||
      (layer !== 14 && data.spatialReference?.wkid !== 4326)
    )
      throw invalidSourceRecord;
    parcel_identifier = id
    await source(name)
    return row
  }
  const point = await feature('situs', 0, 'Parcel_ID'),
    a = point.attributes
  const parcel = await feature('parcel', 1, 'Parcel_no'),
    o = parcel.attributes
  const zone = (await feature('zoning', 14, 'Parcel_no')).attributes
  const addr = site(a)
  const ring = parcel.geometry?.rings?.[0]
  if (
    o.PARCEL_NO_1 !== parcel_identifier ||
    clean(o.Map_no) !== parcel_identifier.split(' ')[0] ||
    !Number.isFinite(a.Lat) ||
    !Number.isFinite(a.Long) ||
    !Number.isFinite(point.geometry?.x) ||
    !Number.isFinite(point.geometry?.y) ||
    Math.abs(a.Lat - point.geometry.y) > 0.00001 ||
    Math.abs(a.Long - point.geometry.x) > 0.00001 ||
    parcel.geometry?.rings?.length !== 1 ||
    ring.length < 4 ||
    ring.some(
      ([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90,
    ) ||
    ring[0][0] !== ring.at(-1)[0] ||
    ring[0][1] !== ring.at(-1)[1]
  )
    throw invalidSourceRecord;
  const gis = 'source_http_request_situs',
    boundary = 'source_http_request_parcel',
    owner = boundary
  function contains(x, y) {
    let inside = false
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1],
        [x2, y2] = ring[i]
      if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) inside = !inside
    }
    return inside
  }

  if (!contains(a.Long, a.Lat)) throw Error('Situs outside parcel')
  const property = {
    parcel_identifier,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (clean(a.Place_Type) === 'RESIDENCE') property.property_usage_type = 'Residential'
  // The layer gives a municipality instead of a zoning code in incorporated areas.
  if (clean(a.Inc_Muni) === 'UNINCORPORATED' && clean(zone.Zone) && !placeholder.test(clean(zone.Zone)))
    property.zoning = zone.Zone.trim()
  await entity('property', property, boundary)
  await link('property_has_source_http_request', 'property', gis)
  if (property.zoning)
    await link('property_has_source_http_request', 'property', 'source_http_request_zoning')
  await entity('normalized_address', addr, gis)
  await entity('parcel', { parcel_identifier }, boundary)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_parcel', 'property', 'parcel')
  const loc = { latitude: a.Lat, longitude: a.Long }
  await entity(
    'location',
    { ...loc, lot: null, block: null, section: null, township: null, range: null },
    gis,
  )
  await link('property_has_location', 'property', 'location')
  await entity('geometry', loc, gis, '_point')
  await link('normalized_address_has_geometry', 'normalized_address', 'geometry_point')
  await entity(
    'geometry',
    { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) },
    boundary,
  )
  await link('parcel_has_geometry', 'parcel', 'geometry')
  const area = squareFeet(ring)
  if (!(area > 0)) throw invalidSourceRecord;
  await entity(
    'lot',
    {
      lot_type: null,
      lot_area_sqft: Math.round(area),
      lot_size_acre: area / 43560,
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
    },
    boundary,
  )
  await link('property_has_lot', 'property', 'lot')
  // In this layer the second owner can continue in the first mailing line.
  let names = o.LASTNAME?.trim()
  const lines = [o.ADDRESS1, o.ADDRESS2, o.ADDRESS3].map(clean).filter((v) => v && v !== 'NULL')
  if (/ AND$/.test(names) && lines.length > 1 && !/^\d/.test(lines[0])) names += ' ' + lines.shift()
  if (names && !placeholder.test(clean(names))) {
    const org = /\b(?:LLC|INC|CORP|LP|LTD)\b/.test(names)
    if (org && /\bAND\b| & /.test(names)) return
    const type = org ? 'company' : 'person'
    const owners = org
      ? [{ name: names, sunbiz_document_number: null }]
      : names
          .split(/ AND | & /)
          .map(person)
          .filter(Boolean)
    let mailing
    if (
      owners.length &&
      lines.length === 1 &&
      /^[1-9]\d+ /.test(lines[0]) &&
      !placeholder.test(lines[0]) &&
      clean(o.CITY) &&
      !placeholder.test(clean(o.CITY)) &&
      /^[A-Z]{2}$/.test(clean(o.STATE)) &&
      /^\d{5}$/.test(String(o.ZIP)) &&
      !/\b(?:UNIT|APT|STE|SUITE)\b|#/.test(lines[0])
    ) {
      const m = mailingAddress(lines[0], o.CITY, o.STATE.trim(), o.ZIP)
      if (
        canonical(lines[0]) === canonical(a.StrFullAdd) &&
        !addr.unit_identifier &&
        m.city_name === addr.city_name &&
        m.state_code === 'GA' &&
        m.postal_code === addr.postal_code
      )
        mailing = 'normalized_address'
      else mailing = await entity('normalized_address', m, owner, '_mail')
    }
    for (const [i, v] of owners.entries()) {
      const key = await entity(type, v, owner, '_' + i)
      await link(type + '_has_property', key, 'property')
      if (mailing) await link(type + '_has_mailing_address', key, mailing)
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
