const pinPattern = /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, message) {
  if (!ok) throw Error(message)
}
function valid(id) {
  return typeof id === 'string' && pinPattern.test(id)
}
function select(input, params) {
  check(
    !Object.keys(params || {}).length &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      valid(input.parcel_id),
    'Expected only Harnett parcel_id (map PIN)',
  )
  return input.parcel_id
}
const bad =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|UNDEFINED|TBD|N\/A|NA|VACANT|NO ADDRESS|NO NAME|NO SITUS|NOT AVAILABLE|PO BOX|P O BOX|MULTIPLE|AND|OR|UNDETERMINED|UNK)\b/
const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak Pnes Bch Ml Hls Fld Cmn Cor Crst Frd Holw'.split(
    ' ',
  )
function address(number, pre, name, type, post, unit, city, zip, full) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const road = [number, pre, name, type, post].filter(Boolean).join(' ')
  const line = clean(full).replace(/, /g, ' ')
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      (!pre || dir.test(pre)) &&
      (!post || dir.test(post)) &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      !bad.test(line) &&
      !bad.test(road) &&
      !bad.test(unit) &&
      !bad.test(city) &&
      !/\b(?:APT|STE|UNIT|LOT|BLDG|SUITE|BOX)\b/.test(name) &&
      ((suffix && !/\b\d+\b/.test(name)) || (!type && /^(US|NC) (?:HWY )?\d+[A-Z]?$/.test(name))) &&
      (!unit || /^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !dir.test(city) &&
      (!zip || /^(?!00000|99999)\d{5}$/.test(zip)),
    'Ambiguous situs',
  )
  const tail = [city, zip ? 'NC' : '', zip].filter(Boolean).join(' ')
  const units = unit
    ? [
        unit,
        '#' + unit,
        '# ' + unit,
        ...['APT', 'UNIT', 'STE', 'SUITE', 'LOT'].map((t) => t + ' ' + unit),
      ]
    : ['']
  check(
    units.some((u) => [road, u, tail].filter(Boolean).join(' ') === line),
    'Full situs conflicts with address components',
  )
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Harnett',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    postal_code: zip || null,
    plus_four_postal_code: null,
  }
}
const endpoint =
  'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
function query(id) {
  return {
    where: ["stcntyfips='37085' AND parno='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  check(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one Harnett parcel',
  )
  const { attributes: p, centroid: c } = data.features[0]
  check(
    p.stcntyfips === '37085' &&
      p.stfips === '37' &&
      p.cntyfips === '085' &&
      p.cntyname === 'Harnett' &&
      p.sstate === 'NC' &&
      p.parno === id &&
      p.nparno === '37085_' + id,
    'Wrong Harnett PIN',
  )
  const city = clean(p.scity),
    line = clean(p.siteadd),
    zip = clean(p.szip)
  check(city && line.endsWith(' ' + city), 'Site city conflict')
  const street = line.slice(0, -city.length - 1)
  const m = /^(\d+[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |LOT |# ?)([A-Z0-9-]+))?$/.exec(street)
  check(m, 'Missing numbered situs')
  const pieces = m[2].split(' '),
    pre = dir.test(pieces[0]) ? pieces.shift() : '',
    post = dir.test(pieces.at(-1)) ? pieces.pop() : ''
  const type = pieces.pop(),
    name = pieces.join(' '),
    unit = clean(p.sunit) || m[3] || ''
  check(!m[3] || m[3] === unit, 'Unit conflict')
  for (const [raw, want] of [
    [p.saddno, m[1]],
    [p.saddpref, pre],
    [p.saddstr, name],
    [p.saddsttyp, type],
    [p.saddstsuf, post],
    [p.saddstname, m[2]],
  ]) {
    check(!clean(raw) || clean(raw) === want, 'Dedicated street conflict')
  }
  const addr = address(m[1], pre, name, type, post, unit, city, zip, line + (zip ? ' NC ' + zip : ''))
  check(
    Number.isFinite(c?.x) && c.x > -80 && c.x < -78 && Number.isFinite(c.y) && c.y > 34 && c.y < 36,
    'Invalid WGS84 centroid',
  )
  const property = {
    parcel_identifier: id,
    property_type: p.struct === 'Y' ? 'Building' : 'LandParcel',
    property_legal_description_text: clean(p.legdecfull) || null,
  }
  if (p.struct === 'Y') property.build_status = 'Improved'
  if (p.structyear) {
    check(
      p.struct === 'Y' && Number.isInteger(p.structyear) && p.structyear >= 1600 && p.structyear < 2100,
      'Conflicting structure year',
    )
    property.property_structure_built_year = p.structyear
  }
  if (clean(p.subdivisio) && !bad.test(clean(p.subdivisio))) property.subdivision = clean(p.subdivisio)
  if (p.parusedsc2 === 'Single Family') property.property_usage_type = 'Residential'
  if (p.parusedsc2 === 'Commercial') property.property_usage_type = 'Commercial'
  const location = {
    longitude: c.x,
    latitude: c.y,
    lot: /^(?:L|LOT|LT)#([A-Z0-9-]+)\b/.exec(property.property_legal_description_text)?.[1] || null,
    block: null,
    range: null,
    township: null,
    section: null,
  }
  return { a: p, addr, property, location }
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source.replace(/-/g, '_')
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !valid(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

async function mapPreparedRecord(helpers) {
  const { caps, link, put, verify, finish } = context(helpers)
  const req = caps[0]?.request,
    q = req?.multiValueQueryString
  const id = /^stcntyfips='37085' AND parno='([^']+)'$/.exec(q?.where?.[0])?.[1]
  verify(id)
  check(
    caps[0].name === 'parcel' &&
      req.method === 'GET' &&
      req.url === endpoint &&
      Object.keys(q).length === Object.keys(query(id)).length &&
      Object.entries(query(id)).every(([k, v]) => q[k]?.length === 1 && q[k][0] === v[0]),
    'Wrong GIS request',
  )
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { a, addr, property, location } = parcel(data, id)

  await put('property', property)
  await put('normalized_address', addr)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', location)
  await link('property_has_location', 'property', 'location')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  check(data.spatialReference?.wkid === 4326 && rings?.length, 'Missing WGS84 boundary')
  if (rings.length === 1) {
    const ring = rings[0]
    check(
      ring.length >= 4 &&
        ring.every(
          ([x, y]) => Number.isFinite(x) && x > -80 && x < -78 && Number.isFinite(y) && y > 34 && y < 36,
        ) &&
        JSON.stringify(ring[0]) === JSON.stringify(ring.at(-1)),
      'Invalid parcel ring',
    )
    await put('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = a.recareatx === 'AC' && a.recareano > 0 ? a.recareano : null
  if (acres || a.Shape__Area > 0) {
    await put('lot', {
      ...{
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        lot_area_sqft: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      lot_size_acre: acres,
      lot_area_sqft: a.Shape__Area > 0 ? Math.round(a.Shape__Area) : null,
      lot_type: acres
        ? acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre'
        : null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  for (const [index, name] of [...new Set([a.ownname, a.ownname2].map(clean))].entries()) {
    if (!name || bad.test(name) || /\b(?:ESTATE|TRUST|ETAL|HEIRS|TRUSTEE|ET UX)\b/.test(name)) continue
    let role, entity
    if (/\b(?:LLC|INC|CORP|COMPANY|LTD|LLP|LP|ASSOCIATION)\.?$/.test(name)) {
      role = 'company'
      entity = { name, sunbiz_document_number: null }
    } else {
      const parts = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
      if (
        !parts ||
        /\b(?:JR|SR|III?|IV|STATE|COUNTY|CITY|TRUSTEES|HOLDINGS|DEVELOPMENT|PROPERTIES|FARMS|CHURCH|ENTERPRISES|GROUP|INVESTMENTS|BANK|PARTNERSHIP)\b/.test(
          name,
        )
      )
        continue
      const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()) || null
      role = 'person'
      entity = {
        last_name: title(parts[1]),
        first_name: title(parts[2]),
        middle_name: title(parts[3]),
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    }
    const owner = await put(role, entity, 'parcel', role + '_' + index)
    await link(role + '_has_property', owner, 'property')
  }

  finish()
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
