// Tuscaloosa County Tax Assessor, ArcGIS item fd22fb624a9f488db9a60eafe1e51b7e.
// Reference only. Further distribution requires the Assessor's permission.
const endpoint =
  'https://services.arcgis.com/AWzSDaKZ41uuVges/arcgis/rest/services/Parcels/FeatureServer/0/query'
const identifier = /^(?!0{16})\d{16}$/
function query(id) {
  return {
    where: ["pclnum='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const feature = data.features?.[0],
    r = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    r?.pclnum !== id ||
    r.Name !== id ||
    typeof r.PCNUM_FMT !== 'string' ||
    !/^\d{2}-\d{2}-\d{2}-\d-\d{3}-\d{3}\.\d{3}$/.test(r.PCNUM_FMT) ||
    r.PCNUM_FMT.replace(/[-.]/g, '') !== id ||
    !Number.isSafeInteger(r.ppin) ||
    r.ppin <= 0
  )
    throw invalidSourceRecord;
  if (typeof r.pcliLocati !== 'string') throw Error('Missing property location')
  const site = address(r.pcliLocati)
  if (/\b(?:CONDO|CONDOMINIUM)S?\b/i.test(r.subdDESC) && !site.unit_identifier)
    throw invalidSourceRecord;
  return { r, site, geometry: feature.geometry }
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const optional = (v) =>
  /^(?:|0+|UNKNOWN|UNASSIGNED|N\/?A|NONE|NULL|TBD|[-.]+)$/i.test(clean(v)) ? null : clean(v)
const missing =
  /\b(?:REDACTED|CONFIDENTIAL|NOT PROVIDED|NOT FOUND|ADDRESS|NONAME|NA|X+|UNKNOWN|UNK|NONE|NULL|MISSING|UNASSIGNED|UNNUMBERED|UNDETERMINED|PLACEHOLDER|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|PENDING|NO (?:ADDRESS|STREET|NUMBER|NAME|SITUS)|UNNAMED|TBD|TBA|VACANT|UNADDRESSED|N\/?A|BOX|TEST|INVALID|MULTIPLE|VARIOUS|UNAVAILABLE|UNDEFINED)\b/
function address(value) {
  const line = clean(value)
    .toUpperCase()
    .replace(/\.(?=\s|$)/g, '')
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE |LOT |TRLR |BLDG )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  if (!m || /^9{5,}/.test(m[1]) || missing.test(line) || /^(?:0+|NA|NIL)$/.test(m[3]))
    throw Error('Invalid street or unit')
  const parts = m[2].split(' ')
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const full = {
    AVENUE: 'AVE',
    STREET: 'ST',
    BOULEVARD: 'BLVD',
    HIGHWAY: 'HWY',
    ROAD: 'RD',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    COVE: 'CV',
    RIDGE: 'RDG',
    TRACE: 'TRCE',
    CROSSING: 'XING',
    POINT: 'PT',
    HOLLOW: 'HOLW',
    MOUNTAIN: 'MTN',
    CREEK: 'CRK',
  }
  const last = parts.at(-1)
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts Pike Vw Park Plz Mtn Lk Crk Holw Hl Ests Lndg Bch Trak Hls'
      .split(' ')
      .find((x) => x.toUpperCase() === (full[last] || last))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!suffix &&
      !/^(?:(?:STATE|COUNTY|CO|US|AL) )?(?:HWY|ROAD|RD|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b(?:RD|ST|DR|LN|AVE|BLVD|CT|CIR|WAY|ROAD|DRIVE|STREET) \d+ /.test(name + ' '))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number:
      /^(?:(?:STATE|COUNTY|CO|US|AL) )?(?:HWY|ROAD|RD|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
    city_name: null,
    state_code: 'AL',
    county_name: 'Tuscaloosa',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function owners(r) {
  const primary = optional(r.pcloNAME)
  if (!primary) return []
  const extra = optional(r.AddlNames)
  if (extra && !primary.endsWith('&') && !/^(?:LLC|INC|LTD|CORP|LP)$/i.test(extra)) return []
  const raw = [primary, extra].filter(Boolean).join(' ')
  const names = raw.toUpperCase().split(/\s+&\s+/)
  if (
    names.length === 1 &&
    /\b(?:LLC|INC|CORP|LTD|LP|COMPANY|BANK|CORPORATION|PARTNERSHIP)\.?$/i.test(raw) &&
    !/\b(?:C\/O|ET AL|TRUST|UNKNOWN)\b/i.test(raw)
  )
    return [['company', { name: raw, sunbiz_document_number: null }]]
  if (
    /\b(?:TRUST|ESTATE|HEIRS|ET AL|TR|INC|LLC|CO|BANK|CORP|LTD|LP|CHURCH|CITY|COUNTY|STATE|ASSOCIATION|PROPERTIES|PARTNERS|AUTHORITY|LAND|FAMILY|COMPANY|UNKNOWN|AND|OR|INVESTMENTS|ENTERPRISES|SCHOOL|DEPARTMENT|BOARD|HOUSING|UNIVERSITY|FOUNDATION|REALTY|MINISTRIES|BAPTIST|C\/O|DECEASED)\b/i.test(
      raw,
    )
  )
    return []
  // The first owner is surname-first. Only accept a subsequent
  // given-name-first owner when their own last word confirms that surname.
  const parties = []
  const surname = names[0].split(' ')[0]
  for (const [i, n] of names.entries()) {
    const ending = / (JR|SR|II|III|IV)$/.exec(n)?.[1]
    const personal = ending ? n.slice(0, -ending.length - 1) : n
    if (i === 0 && !/^[A-Z]{2,} [A-Z]{2,}(?: [A-Z]+)?$/.test(personal)) continue
    if (
      i > 0 &&
      (!/^[A-Z]{2,}(?: [A-Z]+)? [A-Z]{2,}$/.test(personal) || !personal.endsWith(' ' + surname))
    )
      continue
    const parts = personal.split(' ').map((x) => x[0] + x.slice(1).toLowerCase())
    if (i > 0) parts.unshift(parts.pop())
    const [last_name, first_name, middle_name = null] = parts
    parties.push([
      'person',
      {
        last_name,
        first_name,
        middle_name,
        birth_date: null,
        prefix_name: null,
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[ending] || ending || null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ])
  }
  return parties
}
function mailing(r) {
  if (optional(r.addSTRT2)) return
  const city = clean(r.addCITY).toUpperCase(),
    state = clean(r.stABBR).toUpperCase()
  const zip = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(r.addZIP))
  if (!zip || missing.test(city) || !/^[A-Z][A-Z '-]+$/.test(city) || !/^[A-Z]{2}$/.test(state))
    return
  try {
    const a = address([optional(r.addSTRTNUM), optional(r.addSTRT1)].filter(Boolean).join(' '))
    delete a.county_name
    return {
      ...a,
      city_name: city,
      state_code: state,
      postal_code: zip[1],
      plus_four_postal_code: optional(zip[2]),
    }
  } catch {
    return
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const id = /^pclnum='(\d{16})'$/.exec(q?.where?.[0])?.[1]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    !input.capture_documents?.parcel ||
    req?.method !== 'GET' ||
    req.url !== endpoint ||
    Object.keys(req).length !== 3 ||
    !identifier.test(id) ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { r, site, geometry } = parcel(data, id)
  const subdivision = optional(r.subdDESC)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  async function emit(type, fields, key = type) {
    await writeJson(key, fields)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  async function put(type, fields) {
    await emit(type, fields)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      type,
    )
  }
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    subdivision: subdivision || undefined,
  })
  await put('normalized_address', site)
  const block = optional(r.rtBLOCK),
    lot = optional(r.rtLOT)
  // Alabama DOR's 16-digit locator-area-section format. A tax map block
  // is distinct from a subdivision block. The locator is not a PLSS township.
  const section = id.slice(4, 6)
  if (!/^(?:0[1-9]|[12][0-9]|3[0-6])$/.test(section)) throw Error('Invalid survey section')
  await put('location', { lot, block, section, township: null, range: null })

  // This is a provisional roll year and appraisal, not a bill or taxable value.
  if (
    !Number.isSafeInteger(r.tyYEAR) ||
    r.tyYEAR < 1900 ||
    r.tyYEAR > new Date().getUTCFullYear() + 2 ||
    !Number.isFinite(r.appraised) ||
    r.appraised <= 0
  )
    throw invalidSourceRecord;
  await put('tax', {
    tax_year: r.tyYEAR,
    property_market_value_amount: r.appraised,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })

  const book = optional(r.deedBOOK),
    page = optional(r.deedPAGE),
    ref = optional(r.DB_PG)
  if (ref && ref !== '/' && ref !== [book, page].join('/'))
    throw Error('Conflicting last deed references')
  const date = r.deedDATE
  if (date != null) {
    // ArcGIS encodes Central midnight as 05:00 or 06:00 UTC.
    if (
      !Number.isSafeInteger(date) ||
      date <= Date.UTC(1900, 0, 2) ||
      date > Date.now() ||
      ![0, 5, 6].includes(new Date(date).getUTCHours()) ||
      date % 3600000 !== 0 ||
      date === 0
    )
      throw invalidSourceRecord;
    await put('sales_history', {
      ownership_transfer_date: new Date(date).toISOString().slice(0, 10),
    })
  }

  await put('parcel', { parcel_identifier: id })
  if (date != null && (book || page)) {
    await emit('deed', { book: book || undefined, page: page || undefined })
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
  if ([r.rtDEED_ACR, r.rtMAP_ACRE].some((x) => x != null && (!Number.isFinite(x) || x < 0)))
    throw Error('Invalid acreage')
  // Use reported deed acreage before mapped acreage. Web Mercator area is distorted.
  const acres = r.rtDEED_ACR || r.rtMAP_ACRE
  if (acres)
    await put('lot', {
      lot_size_acre: acres || null,
      lot_area_sqft: null,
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
  // The schema has one ring and cannot preserve holes or disjoint parts.
  if (geometry?.rings?.length === 1) {
    const ring = geometry.rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -87.9 ||
          x > -87.05 ||
          y < 32.9 ||
          y > 33.65,
      )
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const parties = owners(r)
  const mail = parties.length && mailing(r)
  if (mail) await emit('normalized_address', mail, 'normalized_address_mail')
  for (const [index, [type, fields]] of parties.entries()) {
    const owner = await emit(type, fields, type + '_' + index)
    await link(type + '_has_property', owner, 'property')
    if (mail) await link(type + '_has_mailing_address', owner, 'normalized_address_mail')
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
