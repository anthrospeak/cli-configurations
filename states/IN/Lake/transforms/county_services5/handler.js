const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip, mailing = false) {
  const bad =
    /^(?:UNK|UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  cityZip = cityZip.replace(/\./g, '')
  const place = /^([A-Z][A-Z '-]*) (IN|IL) (\d{5})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    (!mailing && (place[2] !== 'IN' || !/^46[34]/.test(place[3]))) ||
    bad.test(place[1]) ||
    /\b(?:UNK|UNKNOWN|TBD|TBA|UNASSIGNED|NONE|NULL|UNAVAILABLE|NOT ASSIGNED|REDACTED)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw invalidSourceRecord;
  if (unit.includes(' ') && !/^(?:APT|STE|UNIT|SUITE|#) [A-Z0-9-]+$/.test(unit)) throw invalidSourceRecord;
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|WITHHELD|TEMPORARY|VARIOUS|MULTIPLE|TEST|PLACEHOLDER|INVALID|PENDING|UNK|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: place[2],
    postal_code: place[3],
    plus_four_postal_code: place[4] || null,
    county_name: 'Lake',
    country_code: 'US',
    route_number: null,
  }
}
// Lake County Surveyor's Office, Indiana. Noncommercial reuse with credit.
// https://www.arcgis.com/home/item.html?id=18b6b08c8c7e403cbd9451360c8f5a61
const layer =
  'https://services5.arcgis.com/8CXRnvSfSpwdf0R6/arcgis/rest/services/Lake_County_Parcels/FeatureServer/0/query'
function paramsFor(id) {
  if (typeof id !== 'string' || !/^45-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["PARCELID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function verify(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    a.PARCELID !== id ||
    a.Locstate !== 'IN' ||
    (clean(a.mtaxsetcode) && clean(a.mtaxsetcode) !== id.slice(-3))
  )
    throw invalidSourceRecord;
  const upper = (s) => clean(s).toUpperCase()
  const line = upper(
    [a.LocstreetNumber, a.LocstreetDirection, a.LocstreetName, a.LocstreetSuffix].filter(Boolean).join(' '),
  )
  if (!a.LocstreetNumber || !a.LocstreetName || line !== upper(a.Situs_Add))
    throw Error('Inconsistent situs fields')
  const site = address(line, '', upper(a.Loccity) + ' IN ' + clean(a.LoczipCode))
  const legal = clean(a.mlegalDescription) || null
  const apt = /\b(?:APT|APARTMENT)[. ]+([A-Z0-9-]+)/.exec(upper(legal))
  if (apt && apt[1] !== site.unit_identifier) throw invalidSourceRecord;
  const classes = {
    500: ['LandParcel', /^RES - VACANT PLATTED LOT$/],
    510: ['SingleFamily', /^ONE FAMILY DWELLING PLATTED$/],
    511: ['SingleFamily', /^RES-1-FAMILY 0 - 9\.99 ACRES$/],
    550: ['Condominium', /^CONDOMINIUM - PLATTED$/],
  }
  const code = clean(a.mpropertyclasscode)
  if (
    (code && !Object.hasOwn(classes, code)) ||
    (!code && clean(a.mpropertyclass)) ||
    (code && !classes[code][1].test(upper(a.mpropertyclass))) ||
    ((code === '550' || /\bCONDOMINI/.test(upper(legal))) && !site.unit_identifier)
  )
    throw invalidSourceRecord;
  const type = code ? classes[code][0] : 'LandParcel'
  const rings = data.features[0].geometry?.rings
  if (
    (data.spatialReference?.latestWkid ?? data.spatialReference?.wkid) !== 4326 ||
    !Array.isArray(rings) ||
    rings.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(
      (v) =>
        !Array.isArray(v) ||
        v.length !== 2 ||
        !v.every(Number.isFinite) ||
        v[0] < -87.57 ||
        v[0] > -87.18 ||
        v[1] < 41.14 ||
        v[1] > 41.78,
    ) ||
    new Set(rings[0].map((v) => v.join(','))).size < 3 ||
    rings[0][0].join(',') !== rings[0].at(-1).join(',')
  )
    throw invalidSourceRecord;
  return { a, site, type, polygon: rings[0].map(([longitude, latitude]) => ({ latitude, longitude })) }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [cap] = input.captures.captures
  const data = JSON.parse(readCaptureBytes('parcel').toString())
  const id = data.features?.[0]?.attributes?.PARCELID
  const expected = paramsFor(id),
    req = cap?.request,
    q = req?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    cap.name !== 'parcel' ||
    req?.url !== layer ||
    req.method !== 'GET' ||
    req.body != null ||
    !q ||
    Object.keys(q).length !== 5 ||
    Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]))
  )
    throw invalidSourceRecord;
  const { a, site, type, polygon } = verify(data, id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(key, obj, edge = key) {
    await writeJson(key, obj)
    await link(key + '_has_source_http_request', key, 'source_http_request')
    if (key !== 'property') await link('property_has_' + edge, 'property', key)
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  const legal = clean(a.mlegalDescription) || null
  const lot = /^(.+?) LOT (\d+[A-Z]?)$/i.exec(legal)
  const subdivision = /^(.+? UNIT NO\. \d+) S\. \d+FT\./i.exec(legal)
  const plat = lot && !/\b(?:LOT|PART|PT|EX|OF LOT|TRACT|FT)\b/i.test(lot[1]) ? lot[1] : null
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: type,
    ...(clean(a.mpropertyclasscode) ? { property_usage_type: 'Residential' } : {}),
    ...(a.mpropertyclasscode === '500' ? { build_status: 'VacantLand' } : {}),
    ...(plat || subdivision ? { subdivision: plat || subdivision[1] } : {}),
  })
  await emit('parcel', { parcel_identifier: id })
  await emit('normalized_address', site, 'address')
  const survey = /^(\d{1,2}) (\d{2}N) (\d{1,2}W)$/.exec(clean(a.SecTwpRng))
  if (a.SecTwpRng && !survey) throw Error('Invalid survey location')
  await emit('location', {
    section: survey?.[1] || null,
    township: survey?.[2] || null,
    range: survey?.[3] || null,
    block: null,
    lot: plat ? lot[2] : null,
  })
  await writeJson('geometry', { polygon })
  await link('geometry_has_source_http_request', 'geometry', 'source_http_request')
  await link('parcel_has_geometry', 'parcel', 'geometry')
  if (a.macres != null) {
    if (!Number.isFinite(a.macres) || a.macres < 0) throw Error('Invalid area')
    // A legal acreage may differ from the GIS area. Do not assign the entire footprint to a condo unit.
    const acres = /(?:^|\s)(\d*\.\d+|\d+)\s*AC\b/i.exec(legal)
    const conflict = acres && Math.abs(Number(acres[1]) - a.macres) > 0.001
    if (a.macres * 43560 >= 1 && !site.unit_identifier && !conflict) {
      await emit('lot', {
        lot_area_sqft: Math.round(a.macres * 43560),
        lot_type: a.macres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    }
  }
  await emit('file', {
    name: "Lake County Surveyor's Office, Lake County Parcels (noncommercial)",
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  const owner = clean(a.mdeededOwner)
  const parties = []
  if (/^[A-Z0-9 .-]+\b(?:INC|LLC|CORP|LTD)(?:\s*-\s*[A-Z]+)?\.?$/i.test(owner)) {
    parties.push(['company', { name: owner, sunbiz_document_number: null }])
  } else {
    const m =
      /^([A-Za-z]+(?:-[A-Za-z]+)?), ([A-Za-z]+(?: [A-Z]+)?(?: & [A-Za-z]+(?: [A-Z]+)?)?)(?: (?:H&W|W&H))?$/i.exec(
        owner,
      )
    const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (v) => v.toUpperCase())
    if (
      m &&
      !/\b(?:TRUST|LLC|ESTATE|UNKNOWN|ET AL|INC|HEIRS|ET UX|JR|SR|II|III|IV|NONE|NULL)\b/i.test(owner)
    ) {
      for (const v of m[2].split(' & ')) {
        const [first, middle] = v.split(' ')
        parties.push([
          'person',
          {
            first_name: title(first),
            last_name: title(m[1]),
            middle_name: middle ? title(middle) : null,
            birth_date: null,
            prefix_name: null,
            suffix_name: null,
            us_citizenship_status: null,
            veteran_status: null,
          },
        ])
      }
    }
  }
  // Do not transfer any owner address component to the situs.
  function mailing() {
    const city = clean(a.mailcity)
      .toUpperCase()
      .replace(/^'|^\x60/, '')
    const state = clean(a.mailstate),
      zip = clean(a.mailzipCode)
    const line = clean(a.Mail_Add)
      .toUpperCase()
      .replace(/[.,]/g, '')
      .replace(/^(\d+) (NORTH|EAST|SOUTH|WEST) /, (_, n, d) => n + ' ' + d[0] + ' ')
    if (!line || !city || !['IL', 'IN'].includes(state) || !/^\d{5}$/.test(zip)) return
    try {
      const result = address(line, '', city + ' ' + state + ' ' + zip, true)
      delete result.county_name
      return result
    } catch {
      return
    }
  }
  const mail = parties.length ? mailing() : null
  if (mail) {
    await writeJson('normalized_address_mail', mail)
    await link('normalized_address_has_source_http_request', 'normalized_address_mail', 'source_http_request')
  }
  for (const [i, [kind, party]] of parties.entries()) {
    const key = kind + '_owner_' + i
    await writeJson(key, party)
    await link(kind + '_has_source_http_request', key, 'source_http_request')
    await link(kind + '_has_property', key, 'property')
    if (mail) await link(kind + '_has_mailing_address', key, 'normalized_address_mail')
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
