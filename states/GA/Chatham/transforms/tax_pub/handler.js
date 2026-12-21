// Savannah Area GIS, Chatham County historical parcel digests. In 2019
// SAGIS switched from a hyphenated PIN to the compact map/block/lot form.
const endpoint = 'https://pub.sagis.org/arcgis/rest/services/OpenData/Parcels/MapServer/find'
const validPin = (id) =>
  typeof id === 'string' && /^[1-9]\d{4}[ A-Z0-9]\d{5}[A-Z0-9]{0,4}$/.test(id)
const legacyPin = (id) => [id[0], id.slice(1, 6), id.slice(6, 8), id.slice(8)].join('-')
function query(id, archive) {
  const layers = archive ? Array.from({ length: 21 }, (_, i) => i) : [21, 22, 23, 24, 25, 26, 27]
  return {
    searchText: [archive ? legacyPin(id) : id],
    searchFields: ['PIN'],
    contains: ['false'],
    layers: [layers.join(',')],
    returnGeometry: [String(!archive)],
    sr: ['4326'],
    geometryPrecision: ['7'],
    f: ['json'],
  }
}
function records(data, id, archive) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.results))
    throw Error('Incomplete SAGIS parcel search')
  const pin = archive ? legacyPin(id) : id
  for (const row of data.results) {
    const i = row.layerId,
      expected = (i < 18 ? 'Historic Parcels ' : 'Parcel Digest ') + (1998 + i)
    if (
      !Number.isInteger(i) ||
      i < 0 ||
      i > 27 ||
      i < 21 !== archive ||
      row.layerName !== expected ||
      row.foundFieldName !== 'PIN' ||
      row.value !== pin ||
      row.attributes?.PIN !== pin ||
      (row.attributes.PIN_Legacy &&
        row.attributes.PIN_Legacy !== 'Null' &&
        row.attributes.PIN_Legacy !== legacyPin(id))
    )
      throw invalidSourceRecord;
  }
  if (!archive && data.results.filter((x) => x.layerId === 27).length !== 1)
    throw Error('Expected one current Chatham parcel')
  return data.results
}
const suffixes =
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  )
const clean = (x) => (x == null || x === 'Null' ? '' : String(x).trim().replace(/\s+/g, ' '))
const bad =
  /\b(?:UNKNOWN|UNNAMED|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNADDRESSED|UNLISTED|NOT ASSIGNED|NOT AVAILABLE|NONE|TBD|TBA|NULL|N A|NA|UNK|NO ADDRESS|NO NAME|NO SITUS|NO STREET|NONAME|PENDING|VACANT|MULTIPLE|VARIOUS|WITHHELD|REDACTED|X+|UNDEFINED|T B D|TO BE DETERMINED)\b/i
const suffix = (s) =>
  suffixes.find((k) => k.toUpperCase() === s) ||
  {
    STREET: 'St',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    LANE: 'Ln',
    HIGHWAY: 'Hwy',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    PLACE: 'Pl',
    TERRACE: 'Ter',
  }[s]
const direction = (s) =>
  /^(N|E|S|W|NW|NE|SW|SE)$/.test(s) ? s : { NORTH: 'N', EAST: 'E', SOUTH: 'S', WEST: 'W' }[s]
function street(number, pre, name, type, post, unit) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    bad.test(name.replace(/\./g, '')) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    /\b(?:PO BOX|BOX|APT|SUITE|STE|UNIT|BLDG|LOT|N|E|W|S|SE|SW|NE|NW)\b| \d+$/.test(name) ||
    (pre && !direction(pre)) ||
    (post && !direction(post)) ||
    (type && !suffix(type)) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || bad.test(unit) || /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix(type) || null,
    street_pre_directional_text: direction(pre) || null,
    street_post_directional_text: direction(post) || null,
    unit_identifier: unit || null,
    route_number: null,
    country_code: 'US',
    state_code: 'GA',
    county_name: 'Chatham',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function verify(request, url, q) {
  const p = request?.multiValueQueryString
  if (
    request?.url !== url ||
    request.method !== 'GET' ||
    Object.keys(p || {}).length !== Object.keys(q).length ||
    Object.entries(q).some(
      ([k, v]) => !Array.isArray(p[k]) || p[k].length !== 1 || p[k][0] !== v[0],
    )
  )
    throw Error('Unexpected SAGIS request')
}
function fileURL(request) {
  return (
    request.url +
    '?' +
    Object.entries(request.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/\*/g, '%2A'))
      .join('&')
  )
}
function siteAddress(a) {
  const keys =
    'Num PreDir StreetName StreetType PostDir UnitType UnitNum Full City State Zip'.split(' ')
  const [num, pre, name, type, post, kind, label, line, city, state, zip] = keys.map((k) => {
    const field = 'PropAddress_' + k
    if (!Object.hasOwn(a, field)) throw Error('Missing property address column ' + field)
    return clean(a[field]).toUpperCase()
  })
  const unit = label.replace(/^#+/, '')
  if (label && !unit) throw invalidSourceRecord;
  const base = [num, pre, name, type, post].filter(Boolean).join(' ')
  const forms = unit
    ? [base + ' #' + label, base + ' ' + label, base + ' ' + kind + ' ' + label]
    : [base]
  if (
    !forms.includes(line) ||
    (kind && (!unit || !/^(?:APT|UNIT|STE|SUITE|#|BLDG)$/.test(kind))) ||
    state !== 'GA' ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    bad.test(city) ||
    !/^3\d{4}(-?\d{4})?$/.test(zip)
  )
    throw invalidSourceRecord;
  return {
    ...street(num, pre, name, type, post, unit),
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length > 5 ? zip.slice(-4) : null,
  }
}
const field = (a, ...keys) => clean(a[keys.find((k) => Object.hasOwn(a, k))])
// Legacy rows use a fixed-width street before 2010, then a 30-character
// property address. Require matching house, street, direction and unit.
function sameSite(r, site) {
  const a = r.attributes
  if (r.layerId >= 22) {
    const past = siteAddress(a)
    return Object.keys(site).every((k) => site[k] === past[k])
  }
  const line = field(a, 'PROP_ADDRESS', 'PROP_ADDRE', 'PROPERTY_ADDRESS', 'Property Address')
  const {
    street_number: n,
    street_name: name,
    street_suffix_type: s,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u,
    city_name: city,
  } = site
  if (r.layerId >= 12) {
    const road = [n + (u ? '-' + u : ''), pre, name, s?.toUpperCase(), post]
      .filter(Boolean)
      .join(' ')
    const full = road + ' ' + city
    return (
      line === road ||
      line === full ||
      (line.length === 30 && road.length < 30 && full.startsWith(line))
    )
  }
  const m = /^(.*?) (\d+)([A-Z]?)$/.exec(line)
  if (!m || String(Number(m[2])) !== n || m[3] !== (u || '') || post) return false
  const code = { Ave: 'AV', Cir: 'CR' }[s] || s?.toUpperCase() || ''
  return m[1] === [name, code + (pre || '')].filter(Boolean).join(' ')
}
function amount(s) {
  if (!s) return null
  if (!/^\d+(?:\.\d{1,2})?$/.test(s) || Number(s) > Number.MAX_SAFE_INTEGER)
    throw Error('Invalid digest value')
  return Number(s)
}
function buildingYear(s) {
  if (!clean(s) || Number(s) === 0) return undefined
  if (!/^\d{4}$/.test(s) || Number(s) < 1600 || Number(s) > new Date().getUTCFullYear())
    throw invalidSourceRecord;
  return Number(s)
}
function boundary(row) {
  const rings = row.geometry?.rings
  if (
    row.geometry?.spatialReference?.wkid !== 4326 ||
    !rings?.length ||
    rings.some(
      (r) =>
        r.length < 4 ||
        r[0].join() !== r.at(-1).join() ||
        r.some(
          ([x, y]) =>
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            x < -81.6 ||
            x > -80.7 ||
            y < 31.65 ||
            y > 32.5,
        ),
    )
  )
    throw invalidSourceRecord;
  // Compute the area-weighted centroid relative to a local origin, retaining
  // signed ring orientation for holes and islands.
  const [lon, lat] = rings[0][0]
  let x = 0,
    y = 0,
    area = 0
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const ax = ring[i - 1][0] - lon,
        ay = ring[i - 1][1] - lat,
        bx = ring[i][0] - lon,
        by = ring[i][1] - lat,
        w = ax * by - bx * ay
      x += (ax + bx) * w
      y += (ay + by) * w
      area += w
    }
  if (!area) throw invalidSourceRecord;
  return {
    longitude: +(lon + x / (3 * area)).toFixed(7),
    latitude: +(lat + y / (3 * area)).toFixed(7),
  }
}
function assessment(r) {
  const a = r.attributes
  const market = amount(
    field(a, 'FairMarketValue', 'REAL_ESTATE_VALUE', 'REAL_ESTAT', 'Real Estate Value'),
  )
  const land = amount(field(a, 'FMV_Land', 'LAND_VALUE', 'Land Value'))
  const building = amount(
    field(a, 'FMV_Building', 'BUILDING_VALUE', 'BUILDING_V', 'Building Value'),
  )
  const assessed = amount(
    field(a, 'Total_Assessment', 'TOTAL_ASSESSMENT', 'TOTAL_ASSE', 'Total Assessment'),
  )
  if ([market, land, building, assessed].every((v) => v === null)) return null
  if (
    [market, land, building].every((v) => v !== null) &&
    Math.abs(market - land - building) > 0.01
  )
    throw Error('Conflicting digest values')
  return {
    tax_year: 1998 + r.layerId,
    property_building_amount: building,
    property_land_amount: land,
    ...(assessed !== null ? { property_assessed_value_amount: assessed } : {}),
    ...(market !== null ? { property_market_value_amount: market } : {}),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const id = captures.find((c) => c.name === 'digest')?.request?.multiValueQueryString
    ?.searchText?.[0]
  if (captures.length !== 2 || !validPin(id)) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(name, data, type = name, sources = ['digest']) {
    await writeJson(name, data)
    for (const source of sources)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
    return name
  }
  const rows = []
  for (const source of ['digest', 'archive']) {
    const c = captures.find((t) => t.name === source)
    const archive = source === 'archive'
    verify(c?.request, endpoint, query(id, archive))
    const results = records(JSON.parse(await readCapture(source)), id, archive)
    rows.push(...results)
    const request = 'source_http_request_' + source
    await writeJson(request, c.request)
    if (input.capture_documents)
      await link(
        'source_http_request_has_source_document',
        request,
        input.capture_documents[source],
      )
    await emit(
      'file_' + source,
      {
        name: 'Chatham parcel ' + id + (archive ? ' 1998-2018' : ' 2019-2025'),
        original_url: fileURL(c.request),
      },
      'file',
      [source],
    )
  }
  const current = rows.find((r) => r.layerId === 27),
    a = current.attributes
  const site = siteAddress(a)
  const yearly = new Map()
  for (const row of rows) {
    if (!sameSite(row, site)) continue
    const i = row.layerId,
      old = yearly.get(i)
    if (old) {
      // Some historic layers repeat a parcel for distinct map features.
      const facts = (r) =>
        Object.entries(r.attributes).filter(([k]) =>
          /^(?:REAL_|LAND_VALUE|BUILDING_|TOTAL_ASSE|SALE|Sale|FairMarket|FMV|Total_Assessment|Real Estate|Land Value|Building Value|Total Assessment)/.test(
            k,
          ),
        )
      if (JSON.stringify(facts(row)) !== JSON.stringify(facts(old)))
        throw invalidSourceRecord;
    }
    yearly.set(i, row)
  }
  const history = [...yearly.values()].sort((x, y) => x.layerId - y.layerId)
  const legal = clean(a.Legal_Description)
  // Only take an explicitly labeled subdivision after a single lot.
  const subdivision = /^(?:LOT|LT) [A-Z0-9-]+ ([A-Z][A-Z '.-]*?) SUB(?:DIVISION)?(?: |$)/.exec(
    legal,
  )?.[1]
  const usage =
    clean(a.Commercial_Cat) === 'RES'
      ? 'Residential'
      : /^C\d$/.test(a.Property_Use)
        ? 'Commercial'
        : undefined
  await emit('property', {
    parcel_identifier: a.PIN,
    property_type: 'LandParcel',
    subdivision,
    property_legal_description_text: legal || null,
    property_structure_built_year: buildingYear(a.YearBuilt),
    property_effective_built_year: buildingYear(a.Effective_YB),
    property_usage_type: usage,
  })
  for (const source of ['digest', 'archive'])
    await link('property_has_file', 'property', 'file_' + source)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const lot = /^(?:LOT|LT) ([A-Z0-9-]+)\b(?! (?:AND |& |THRU ))/.exec(legal)?.[1] || null
  const block = /\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  await emit('location', {
    lot,
    block,
    section: null,
    range: null,
    township: null,
    ...boundary(current),
  })
  await link('property_has_location', 'property', 'location')
  const taxes = history.map(assessment).filter(Boolean)
  for (const tax of taxes) {
    const source = tax.tax_year < 2019 ? 'archive' : 'digest'
    const key = await emit('tax_' + tax.tax_year, tax, 'tax', [source])
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file_' + source)
  }
  if (!taxes.length) throw invalidSourceRecord;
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
