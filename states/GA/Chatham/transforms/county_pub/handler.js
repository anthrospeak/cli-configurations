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
function parseLine(s) {
  const m = /^([1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |SUITE |STE |#\s*)([A-Z0-9-]+))?$/.exec(
    clean(s).toUpperCase(),
  )
  if (!m) throw Error('Missing situs')
  const words = m[2].split(' ')
  const pre = words.length > 2 && direction(words[0]) ? words.shift() : ''
  const post = words.length > 2 && direction(words.at(-1)) ? words.pop() : ''
  const type = words.length > 1 && suffix(words.at(-1)) ? words.pop() : ''
  if (!type && words.length > 1 && suffix(words.at(-2)))
    throw Error('Missing or ambiguous address unit')
  return street(m[1], pre, words.join(' '), type, post, m[3])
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
function saleRecord(r) {
  const a = r.attributes
  const price = amount(field(a, 'Sale_Price', 'SALE_PRICE', 'Sale Price'))
  const packed = field(a, 'SALES_DATE')
  const yy = packed ? packed.slice(0, 4) : field(a, 'Sale_YY', 'SALE_YY', 'Sale Year')
  const mm = packed ? packed.slice(4, 6) : field(a, 'Sale_MM', 'SALE_MM', 'Sale Month')
  const dd = packed ? packed.slice(6) : field(a, 'Sale_DD', 'SALE_DD', 'Sale Day')
  let book = field(a, 'Sale_Book', 'SALE_OR_BOOK', 'SALE_OR_BO', 'Sale or Book')
  let page = field(a, 'Sale_Page', 'SALE_OR_PAGE', 'SALE_OR_PA', 'Sale or Page')
  if (packed && /^\w+ \w+$/.test(page)) [book, page] = page.split(' ')
  if (!/^[A-Z0-9-]+$/.test(book) || !/^\d+$/.test(page) || /^0+$/.test(book) || /^0+$/.test(page)) {
    book = ''
    page = ''
  }
  if (
    !/^\d{0,4}$/.test(yy) ||
    !/^\d{0,2}$/.test(mm) ||
    !/^\d{0,2}$/.test(dd) ||
    (packed && !/^\d{8}$/.test(packed))
  )
    throw Error('Malformed transfer date')
  if (!Number(yy) && !Number(mm) && !Number(dd) && !price) return null
  const multi =
    /\b(?:MULTI(?:PLE)?[- ]?(?:PARCELS?|LOTS?)|BULK|PACKAGE|PORTFOLIO|ASSEMBLAGE|PARCELS)\b/i.test(
      [
        a.Legal_Description,
        a.LEGAL_1,
        a.LEGAL_2,
        a.PROP_DESC,
        a['Legal Description 1'],
        a['Legal Description 2'],
        a.Sale_Quality,
      ].join(' '),
    )
  return {
    yy,
    mm: Number(mm),
    dd: Number(dd),
    price,
    book,
    page,
    multi,
    source: r.layerId < 21 ? 'archive' : 'digest',
  }
}
function transfers(rows) {
  const items = rows.map(saleRecord).filter(Boolean)
  const grouped = new Map()
  for (const x of items) {
    // A short year alone does not identify a century. Require a matching
    // full year in another edition of this parcel's own digest.
    if (x.yy && x.yy.length <= 2) {
      const years = new Set(
        items
          .filter(
            (y) =>
              y.yy.length === 4 &&
              Number(y.yy) >= 1800 &&
              Number(y.yy) % 100 === Number(x.yy) &&
              y.mm === x.mm &&
              y.dd === x.dd &&
              y.price === x.price &&
              x.book === y.book,
          )
          .map((y) => y.yy),
      )
      x.yy = years.size === 1 ? [...years][0] : ''
    }
    if (x.yy === '0000') x.yy = ''
    let date = null
    if (x.yy && x.mm && x.dd) {
      date = x.yy + '-' + String(x.mm).padStart(2, '0') + '-' + String(x.dd).padStart(2, '0')
      if (
        Number(x.yy) < 1800 ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date ||
        Date.parse(date) > Date.now() + 86400000 ||
        ['1899-12-30', '1900-01-01'].includes(date)
      )
        throw invalidSourceRecord;
    }
    // The same deed can recur with a changed date or zero padding.
    const datedDays = new Set(
      items
        .filter((y) => !y.book && y.yy === x.yy && y.mm === x.mm && y.price === x.price && y.dd)
        .map((y) => y.dd),
    )
    const key = x.book
      ? x.book + '/' + x.page.replace(/^0+/, '')
      : x.yy + '-' + x.mm + '-' + x.price + (datedDays.size > 1 ? '-' + x.dd : '')
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push({ ...x, date })
  }
  const result = []
  for (const entries of grouped.values()) {
    const dates = new Set(entries.map((x) => x.date).filter(Boolean))
    const prices = new Set(entries.map((x) => x.price).filter((v) => v !== null))
    const date = dates.size === 1 ? [...dates][0] : null
    const price = prices.size === 1 && !entries.some((x) => x.multi) ? [...prices][0] : null
    if (!date && !price) continue
    const { book, page } = entries.at(-1)
    result.push({
      sale: {
        ownership_transfer_date: date,
        ...(price !== null ? { purchase_price_amount: price } : {}),
      },
      deed: book ? { book, page } : null,
      sources: [...new Set(entries.map((x) => x.source))],
    })
  }
  return result
}
function owners(a) {
  const first = clean(a.Owner).replace(/ &$/, ''),
    second = clean(a.Owner2)
  if (
    /\b(?:DIOCESE|CHURCH|ARCHDIOCESE) OF [A-Z][A-Z .'-]*$/.test(first + ' ' + second) &&
    /^OF /.test(second)
  ) {
    return [['company', { name: first + ' ' + second, sunbiz_document_number: null }]]
  }
  const result = []
  for (const raw of [first, second]) {
    if (
      !raw ||
      bad.test(raw) ||
      /\b(?:ET AL|ETAL|HEIRS|ESTATE|TRUSTEE|TRUST|REDACTED|C\/O)\b/.test(raw)
    )
      continue
    if (/\b(?:LLC|INC|LTD|CORP|LLP|LP|CORPORATION|COMPANY|CHURCH|AUTHORITY)\.?$/.test(raw)) {
      result.push(['company', { name: raw, sunbiz_document_number: null }])
      continue
    }
    if (
      /\b(?:DIOCESE|ARCHDIOCESE|ASSOC|PROPERTIES|BANK|CHURCH|CITY|COUNTY|STATE|GROUP|INVESTMENTS|DEVELOPMENT|HOLDINGS|JR|SR|II|III|IV|LLC|INC|LP|LTD|COMPANY|CORP|OF)\b/.test(
        raw,
      )
    )
      continue
    const m =
      /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: ([A-Z]+))?(?: & ([A-Z][A-Z'-]+)(?: ([A-Z]+))?)?$/.exec(
        raw.replace(/\./g, '').replace(/\*$/, ''),
      )
    if (!m) continue
    const title = (s) =>
      s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (v) => v.toUpperCase()) : null
    for (const i of [2, 4])
      if (m[i])
        result.push([
          'person',
          {
            last_name: title(m[1]),
            first_name: title(m[i]),
            middle_name: title(m[i + 1]),
            suffix_name: null,
            prefix_name: null,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          },
        ])
  }
  return result
}
function mailing(a) {
  const line = clean(a.Mailing_Address),
    city = clean(a.Mailing_City),
    state = clean(a.Mailing_State),
    zip = clean(a.Mailing_Zip)
  if (
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    bad.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(-?\d{4})?$/.test(zip) ||
    /^(P\.?O\.? BOX|BOX) /.test(line)
  )
    return null
  const m = /^(\d+)-([A-Z]) (.+)$/.exec(line)
  try {
    const { county_name, ...mail } = parseLine(m ? m[1] + ' ' + m[3] + ' #' + m[2] : line)
    if (!mail.street_suffix_type) return null
    return {
      ...mail,
      city_name: city,
      state_code: state,
      postal_code: zip.slice(0, 5),
      plus_four_postal_code: zip.length > 5 ? zip.slice(-4) : null,
    }
  } catch {
    return null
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
  await emit('parcel', { parcel_identifier: a.PIN })
  await link('property_has_parcel', 'property', 'parcel')
  // The geometry schema supports a single exterior ring, not holes.
  if (current.geometry.rings.length === 1) {
    await emit('geometry', {
      polygon: current.geometry.rings[0].map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = Number(clean(a.Acres))
  if (!Number.isFinite(acres) || acres < 0) throw Error('Invalid acreage')
  if (acres > 0) {
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    await link('property_has_lot', 'property', 'lot')
  }
  const parties = owners(a),
    mail = mailing(a)
  if (parties.length && mail) await emit('normalized_address_mail', mail, 'normalized_address')
  for (const [i, [type, data]] of parties.entries()) {
    const key = await emit(type + '_' + i, data, type)
    await link(type + '_has_property', key, 'property')
    if (mail) await link(type + '_has_mailing_address', key, 'normalized_address_mail')
  }
  const taxes = history.map(assessment).filter(Boolean)
  for (const tax of taxes) {
    const source = tax.tax_year < 2019 ? 'archive' : 'digest'
    const key = await emit('tax_' + tax.tax_year, tax, 'tax', [source])
    await link('property_has_tax', 'property', key)
  }
  const sales = transfers(history)
  for (const [i, { sale, deed, sources }] of sales.entries()) {
    const key = await emit('sales_history_' + i, sale, 'sales_history', sources)
    await link('property_has_sales_history', 'property', key)
    if (deed) {
      const k = await emit('deed_' + i, deed, 'deed', sources)
      await link('sales_history_has_deed', key, k)
      for (const source of sources) await link('deed_has_file', k, 'file_' + source)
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
