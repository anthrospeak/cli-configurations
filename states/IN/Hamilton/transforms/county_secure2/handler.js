const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  line = line.replace(/\b(NORTH|EAST|SOUTH|WEST)\b/g, (v) => v[0]).replace(/\.$/, '')
  const bad =
    /^(?:UNKNOWN|VACANT|NONE|NOT AVAILABLE|REDACTED|INVALID|MISSING|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IN (4[67]\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNKNOWN|TBD|UNASSIGNED|NONE|NULL)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw invalidSourceRecord;
  const marker = /(?:^|,? )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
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
    BOULEVARD: 'Blvd',
    TRAIL: 'Trl',
    WAY: 'Way',
    PARKWAY: 'Pkwy',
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
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO ADDRESS|NOT ASSIGNED|REDACTED|COMMON PROPERTY)\b/.test(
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
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Hamilton',
    country_code: 'US',
    route_number: null,
  }
}
const origin = 'https://secure2.hamiltoncounty.in.gov'
const api = origin + '/propertyreports/api/'
const digits = (s) => String(s).replace(/[.-]/g, '')
const upper = (s) => clean(s).toUpperCase()
const countyId = /^\d\d-\d\d-\d\d-\d\d-\d\d-\d{3}\.\d{3}$/
const stateId = /^29-\d\d-\d\d-\d{3}-\d{3}\.\d{3}-\d{3}$/
function check(ok, message) {
  if (!ok) throw Error(message)
}
function siteOf(row, g) {
  check(
    !g.error &&
      !g.ownershipNull &&
      g.parcel === row.parcel &&
      g.parcelFormat === row.parcelFormat &&
      g.stateParcelFormat === row.stateParcelFormat &&
      g.homesteadCertName !== 'Not Available',
    'Missing, restricted or foreign property',
  )
  const cityZip = (s) => upper(s).replace(/, /, ' ')
  const site = address(
    upper(g.propAddressLine1ParcelOwnership),
    '',
    cityZip(g.propAddressLine2ParcelOwnership),
  )
  const legalUnits = [
    ...String(g.legal || '').matchAll(/(?:^|[\r\n])Unit +([A-Za-z0-9-]+)(?=[\r\n]|$)/gi),
  ]
  check(
    legalUnits.every((m) => upper(m[1]) === site.unit_identifier),
    'Conflicting legal unit',
  )
  function same(line, city, short = false) {
    const a = address(upper(line), '', cityZip(city))
    // The abbreviated statement line may omit a direction. Ownership and Search must agree in full.
    if (short && !a.street_pre_directional_text)
      a.street_pre_directional_text = site.street_pre_directional_text
    // Preserve an explicit unit only when both search and title agree,
    // and the legal description independently identifies it.
    if (short && !a.unit_identifier && legalUnits.length === 1) a.unit_identifier = site.unit_identifier
    check(
      JSON.stringify(a) === JSON.stringify(site),
      'Inconsistent property street, unit, city or postal code',
    )
  }
  same(row.propAddress, g.propAddressLine2ParcelOwnership)
  same(g.propAddressLine1, g.propAddressLine2, true)
  return { site, same }
}
async function records(id, get) {
  check(typeof id === 'string' && /^29\d{16}$/.test(id), 'Expected 18 digit Hamilton state parcel')
  const search = await get('search', api + 'Search', { selector: id })
  check(Array.isArray(search) && search.length === 1, 'Expected one parcel')
  const row = search[0]
  check(
    !row.error &&
      stateId.test(row.stateParcelFormat) &&
      digits(row.stateParcelFormat) === id &&
      countyId.test(row.parcelFormat) &&
      row.parcel === digits(row.parcelFormat),
    'Incorrect state or county parcel',
  )
  const parcel = row.parcel
  const g = await get('general', api + 'Property', { selector: 'general', parcel })
  const { site, same } = siteOf(row, g)
  const assessments = await get('assessments', api + 'Property', { selector: 'assessments', parcel })
  const year = (y) => typeof y === 'string' && /^20\d\d$/.test(y)
  check(
    Array.isArray(assessments) &&
      assessments.length &&
      new Set(assessments.map((a) => a.taxYear)).size === assessments.length,
    'Missing or duplicate assessments',
  )
  for (const a of assessments) {
    check(
      !a.error &&
        year(a.taxYear) &&
        +a.paidYear === +a.taxYear + 1 &&
        (!a.stateParcelFormat || a.stateParcelFormat === row.stateParcelFormat) &&
        (!a.parcel || a.parcel === parcel) &&
        (!a.parcelFormat || a.parcelFormat === row.parcelFormat),
      'Foreign assessment or year',
    )
  }
  const current = assessments.reduce((a, b) => (a.taxYear > b.taxYear ? a : b))
  check(
    current.fileExists === true &&
      /^\d{10}$/.test(current.lrsnFormatted) &&
      current.pdfURL ===
        origin + '/publicdocs/PRC/PRC' + current.taxYear + '/' + current.lrsnFormatted + '.pdf',
    'Missing or invalid record card',
  )
  const bytes = await get('card', current.pdfURL, {}, true)
  let transfers = [],
    bills = []
  transfers = await get('transfers', api + 'Transfer', { parcel: row.parcelFormat })
  check(
    Array.isArray(transfers) &&
      transfers.every(
        (t) => t.RedactTag === 'N' && t.type && t.date && typeof t.fromParcel === 'string',
      ),
    'Restricted or incomplete transfer history',
  )
  const statements = await get('statements', api + 'Statement', { selector: 'list', parcel })
  check(
    Array.isArray(statements) && new Set(statements.map((a) => a.year)).size === statements.length,
    'Bad tax statement index',
  )
  for (const st of statements) {
    check(st.parcelFormat === row.parcelFormat && year(st.year), 'Invalid tax statement')
    const b = await get('tax' + st.year, api + 'Statement', {
      selector: 'report',
      parcel,
      year: st.year,
    })
    check(
      !b.error &&
        b.parcelFormat === row.parcelFormat &&
        b.stateParcelFormat === row.stateParcelFormat &&
        b.taxYear === st.year,
      'Mismatched tax notice',
    )
    bills.push(b)
  }
  return { row, g, site, same, assessments, current, bytes, transfers, bills }
}
// Bounded RFC 1950/1951 reader for the report's FlateDecode text streams.
// Both CLI sandboxes expose bytes but no PDF text or compression library.
function inflate(bytes) {
  let pos = 16
  const out = []
  function bits(n) {
    if (pos + n > bytes.length * 8 - 32) throw Error('Truncated compressed text')
    let v = 0
    for (let i = 0; i < n; i++, pos++) v |= ((bytes[pos >> 3] >> pos % 8) & 1) << i
    return v
  }
  function decoder(lengths) {
    const tables = Array.from({ length: 16 }, () => new Map())
    let code = 0
    for (let n = 1; n <= 15; n++) {
      code *= 2
      lengths.forEach((len, k) => {
        if (len === n) tables[n].set(code++, k)
      })
      if (code > 2 ** n) throw Error('Invalid Huffman tree')
    }
    return () => {
      let prefix = 0
      for (let n = 1; n <= 15; n++) {
        prefix = 2 * prefix + bits(1)
        if (tables[n].has(prefix)) return tables[n].get(prefix)
      }
      throw Error('Invalid compressed symbol')
    }
  }
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32 || (256 * bytes[0] + bytes[1]) % 31)
    throw Error('Unsupported compression')
  let last = false
  do {
    last = bits(1)
    const mode = bits(2)
    if (mode !== 1 && mode !== 2) throw Error('Unexpected report compression block')
    let literal, distance
    if (mode === 1) {
      literal = decoder(
        Array.from({ length: 288 }, (_, n) => (n < 144 ? 8 : n < 256 ? 9 : n < 280 ? 7 : 8)),
      )
      distance = decoder(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
      const tree = Array(19).fill(0)
      for (let i = 0; i < nc; i++) tree[order[i]] = bits(3)
      const next = decoder(tree),
        lengths = []
      while (lengths.length < nl + nd) {
        const n = next()
        if (n < 16) lengths.push(n)
        else {
          if (n === 16 && !lengths.length) throw Error('Invalid repeat')
          const run = n === 16 ? 3 + bits(2) : n === 17 ? 3 + bits(3) : 11 + bits(7)
          lengths.push(...Array(run).fill(n === 16 ? lengths.at(-1) : 0))
        }
      }
      if (lengths.length !== nl + nd || !lengths[256]) throw Error('Invalid compressed text tree')
      literal = decoder(lengths.slice(0, nl))
      distance = decoder(lengths.slice(nl))
    }
    while (true) {
      if (out.length > 200000) throw Error('Oversized report stream')
      const symbol = literal()
      if (symbol === 256) break
      if (symbol < 256) {
        out.push(symbol)
        continue
      }
      if (symbol > 285) throw Error('Invalid length')
      const i = symbol - 257
      const length =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
        ][i] + bits(i === 28 ? 0 : Math.max(0, (i >> 2) - 1))
      const d = distance(),
        extra = Math.max(0, (d >> 1) - 1)
      const offset = d < 4 ? d + 1 : 1 + ((2 + (d % 2)) << extra) + bits(extra)
      if (d >= 30 || offset > out.length) throw Error('Invalid distance')
      for (let j = 0; j < length; j++) out.push(out[out.length - offset])
    }
  } while (!last)
  let a = 1,
    b = 0
  for (const v of out) {
    a = (a + v) % 65521
    b = (b + a) % 65521
  }
  if (
    Math.ceil(pos / 8) + 4 !== bytes.length ||
    bytes.slice(-4).reduce((n, v) => 256 * n + v, 0) !== 65536 * b + a
  )
    throw Error('Corrupt PDF stream')
  return out.map((v) => String.fromCharCode(v)).join('')
}
// Use only the last revision of each page's direct FlateDecode stream.
function streams(bytes) {
  if (bytes.length > 6000000) throw Error('Oversize PDF')
  let raw = ''
  for (let i = 0; i < bytes.length; i += 2048) raw += String.fromCharCode(...bytes.subarray(i, i + 2048))
  if (!raw.startsWith('%PDF-') || raw.includes('/Encrypt') || !raw.trimEnd().endsWith('%%EOF'))
    throw Error('Invalid PDF')
  const objects = new Map()
  for (const m of raw.matchAll(/(?:^|[\r\n])(\d+) 0 obj\s*<<([\s\S]*?)>>\s*(stream\r?\n|endobj)/g)) {
    objects.set(m[1], { dict: m[2], start: m.index + m[0].length })
  }
  const tree = [...objects.values()].filter((v) => /\/Type\s*\/Pages\b/.test(v.dict))
  if (tree.length !== 1) throw Error('Unsupported page tree')
  const kids = tree[0].dict.match(/\/Kids\s*\[([^\]]+)\]/)?.[1] || ''
  const ids = Array.from(kids.matchAll(/(\d+) 0 R/g), (m) => m[1])
  if (!ids.length || ids.length !== Number(tree[0].dict.match(/\/Count\s*(\d+)/)?.[1]))
    throw Error('Missing PDF pages')
  return ids.map((id) => {
    const page = objects.get(id)?.dict
    const num = page?.match(/\/Contents\s*\[?\s*(\d+) 0 R\s*\]?/)?.[1]
    const obj = objects.get(num),
      length = Number(obj?.dict.match(/\/Length\s*(\d+)/)?.[1])
    if (
      !length ||
      !obj.dict.match(/\/Filter\s*\/FlateDecode/) ||
      !/^\s*endstream/.test(raw.slice(obj.start + length, obj.start + length + 20))
    )
      throw Error('Unsupported page stream')
    return inflate(bytes.subarray(obj.start, obj.start + length))
  })
}
// The current county PRC uses positioning matrices and Identity-H glyphs.
// Restrict decoding to the verified printable ASCII range.
function cardPages(bytes) {
  return streams(bytes).map((raw) => {
    const cells = []
    for (const m of raw.matchAll(/([\d.]+) ([\d.]+) Tm\s*\[([^\]]+)\] TJ/g)) {
      const text = m[3].replace(/<([\dA-Fa-f]{4})>|[^<>]+/g, (_, hex) => {
        if (!hex) return ''
        const n = parseInt(hex, 16) + 29
        return n >= 32 && n <= 126 ? String.fromCharCode(n) : '\uFFFD'
      })
      cells.push({ x: Math.round(+m[1]), y: Math.round(+m[2]), text: clean(text) })
    }
    check(
      cells.length > 30 || (raw.length < 100 && raw.trim().endsWith(' cm')),
      'Unrecognized card layout',
    )
    return cells
  })
}
function cardData(r) {
  const pages = cardPages(r.bytes),
    front = pages[0]
  const find = (x, y) => front.find((v) => v.x === x && v.y === y)?.text
  check(
    find(19, 60) === r.row.stateParcelFormat &&
      find(499, 36) === 'Tax ID ' + r.row.parcel &&
      find(14, 99) === 'Property Address' &&
      find(14, 147) === 'Property Class' &&
      find(960, 41) === '1',
    'Unverified or multiple property cards',
  )
  r.same(find(19, 108), r.g.propAddressLine2ParcelOwnership)
  const cls = find(19, 156)
  let type
  if (/^51[012] Res 1 fam/.test(cls)) type = 'SingleFamily'
  else if (cls === '100 Agri Vacant land') type = 'LandParcel'
  else if (/^50\d Res Vacant/.test(cls)) type = 'LandParcel'
  else if (
    /^(447|455) Com/.test(cls) &&
    r.site.unit_identifier &&
    /Square Feet \(condo\)/i.test(r.g.legal)
  )
    type = 'Condominium'
  else if (/^550 .*Condo/i.test(cls) && r.site.unit_identifier) type = 'Condominium'
  else throw Error('Unsupported Hamilton property class ' + cls)
  const info = {
    property_type: type,
    property_usage_type: cls.startsWith('100 ')
      ? 'Agricultural'
      : cls.startsWith('4')
        ? 'Commercial'
        : 'Residential',
    property_legal_description_text: clean(r.g.legal) || null,
    parcel_identifier: r.row.stateParcelFormat,
    subdivision: clean(r.g.subdivisionName) || null,
  }
  if (type === 'LandParcel') info.build_status = 'VacantLand'
  const unitArea = /Square Feet \(condo\)\s*([\d,]+)\.00\b/i.exec(r.g.legal)
  if (type === 'Condominium' && unitArea) info.total_area = unitArea[1].replace(/,/g, '')
  const side = pages[1] || []
  if (side.length)
    check(
      side.some((v) => v.text.includes(r.row.stateParcelFormat)),
      'Foreign improvement page',
    )
  const left = side.filter((v) => v.x === 29).map((v) => v.text)
  const field = (key) =>
    left
      .find((s) => s.startsWith(key))
      ?.slice(key.length)
      .trim()
  const area = field('Above Grade Finished Area:')
  if (/^[1-9]\d+$/.test(area)) info.livable_floor_area = area
  const dwell = side.filter(
    (v) =>
      v.x === 353 &&
      (info.property_usage_type === 'Commercial' ? /^C [A-Z]+ /.test(v.text) : /^D DWELL /.test(v.text)),
  )
  if (dwell.length === 1) {
    const years = dwell[0].text.match(/\b((?:18|19|20)\d\d) ((?:18|19|20)\d\d)\b/)
    const pct = dwell[0].text.match(/ (\d+) \d+$/)?.[1]
    if (pct === '100') {
      info.build_status = 'Improved'
      if (years) {
        info.property_structure_built_year = +years[1]
        info.property_effective_built_year = +years[2]
      }
    } else if (+pct > 0 && +pct < 100) info.build_status = 'UnderConstruction'
  }
  check(
    front.some((v) => v.y === 214 && v.text.endsWith('/' + r.current.taxYear)),
    'Card year mismatch',
  )
  return { info, front, side, left, field, find }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    seen = new Set()
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function replay(name, url, args, pdf) {
    const req = caps.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString || {}
    check(
      req?.method === 'GET' &&
        req.url === url &&
        req.body == null &&
        !seen.has(name) &&
        Object.keys(q).length === Object.keys(args).length &&
        Object.keys(args).every((k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === args[k]),
      'Foreign or malformed ' + name + ' query',
    )
    seen.add(name)
    await writeJson('source_http_request_' + name, req)
    await link(
      'source_http_request_has_source_document',
      'source_http_request_' + name,
      input.capture_documents[name],
    )
    const bytes = readCaptureBytes(name)
    return pdf ? bytes : JSON.parse(bytes.toString())
  }
  const id = caps.find((c) => c.name === 'search')?.request.multiValueQueryString?.selector?.[0]
  const r = await records(id, replay)
  check(seen.size === caps.length, 'Extra captures')
  const { g, row, site } = r
  const { info, front, side, field, left, find } = cardData(r)
  const evidence = (key, type, name) =>
    link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  async function put(type, obj, refs, edge = type, key = type) {
    await writeJson(key, obj)
    for (const name of refs) await evidence(key, type, name)
    if (edge) await link('property_has_' + edge, 'property', key)
    return key
  }
  await put('property', info, ['general', 'assessments', 'card'], null)
  await put('normalized_address', site, ['search', 'general', 'card'], 'address')
  const parts = /^(\d+)\/(\d+)\/(\d+)$/.exec(g.sectionTownRange)
  await put(
    'location',
    {
      section: parts?.[1] || null,
      township: parts?.[2] || null,
      range: parts?.[3] || null,
      block: null,
      lot: clean(g.lot) || null,
    },
    ['general'],
  )
  await put(
    'file',
    {
      name: 'Hamilton County ' + r.current.taxYear + ' Property Record Card',
      file_format: 'pdf',
      original_url: r.current.pdfURL,
    },
    ['card'],
    'file',
    'file_card',
  )
  await put(
    'file',
    {
      name: 'Hamilton County Property Reports ' + row.parcelFormat,
      original_url: origin + '/propertyreports/reports.aspx?parcel=' + row.parcel,
    },
    ['general'],
    'file',
    'file_reports',
  )
  await put('parcel', { parcel_identifier: row.stateParcelFormat }, ['search', 'general', 'card'])
  const blank = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]))
  const acres = Number(g.deededAcres)
  if (acres > 0 && Number.isFinite(acres))
    await put(
      'lot',
      {
        ...blank(
          'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
        ),
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      },
      ['general'],
    )
  if (side.length && (field('Story Height:') || info.property_usage_type === 'Commercial')) {
    const structure = blank(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    )
    if (Number(field('Story Height:')) > 0) structure.number_of_stories = Number(field('Story Height:'))
    if (
      side.some((v) => v.x === 731 && /^\d+ Crawl ---- /.test(v.text)) &&
      field('Basement:') === 'None'
    )
      structure.foundation_type = 'Crawl Space'
    if (field('Material:') === 'Asphalt shingles') structure.roof_material_type = 'Shingle'
    const basement = field('Basement:')
    if (['1/4', '1/2', '3/4', 'Partial'].includes(basement))
      structure.foundation_type = 'Partial Basement'
    if (basement === 'Full') structure.foundation_type = 'Full Basement'
    if (left.includes('Slab 1.0') || left.includes('Slab B, 1.0'))
      structure.subfloor_material = 'Concrete Slab'
    const between = (a, b) =>
      left.indexOf(b) > left.indexOf(a) && left.includes(a)
        ? left.slice(left.indexOf(a) + 1, left.indexOf(b))
        : []
    const walls = between('EXTERIOR COVER', 'INTERIOR FINISH').filter((s) => !s.endsWith(' B'))
    if (walls.length === 1 && /^Brick /.test(walls[0]))
      structure.exterior_wall_material_primary = 'Brick'
    if (walls.length === 1 && /^Wood siding /.test(walls[0]))
      structure.exterior_wall_material_primary = 'Wood Siding'
    if (between('INTERIOR FINISH', 'ACCOMMODATIONS').some((x) => /^Drywall /.test(x)))
      structure.interior_wall_surface_material_primary = 'Drywall'
    const floors = between('FLOORING', 'EXTERIOR COVER').filter(
      (x) => !/^Slab |^Sub and joists /.test(x),
    )
    if (floors.length === 1 && floors[0].startsWith('Carpet '))
      structure.flooring_material_primary = 'Carpet'
    if (info.property_usage_type === 'Commercial') {
      if (left.includes('Built-up') && left.includes('ROOFING'))
        structure.roof_covering_material = 'Built-Up Roof'
      if (left.includes('Brick Yes') && left.includes('WALLS'))
        structure.exterior_wall_material_primary = 'Brick'
      // Commercial FINISH columns are UF, SF, FO, FD. Only take a
      // directly labeled first floor whose entire area is in UF.
      const finish = between('FINISH', 'HEATING AND AIR CONDITIONING')
      const base = finish.find((x) => /^1 [1-9]\d* 0 0 0$/.test(x))
      if (finish.includes('UF SF FO FD') && base)
        structure.unfinished_base_area = Number(base.split(' ')[1])
    }
    const areas = []
    for (const line of side.filter((v) => v.x === 731)) {
      const m = line.text.match(/(?:^| )(\d+) ([123]\.0|Bsmt) (\d+) \d+$/)
      if (!m || +m[3] > +m[1]) continue
      const [base, level, finished] = [+m[1], m[2], +m[3]]
      const k = level === 'Bsmt' ? 'basement' : level === '1.0' ? 'base' : 'upper_story'
      structure['finished_' + k + '_area'] = (structure['finished_' + k + '_area'] || 0) + finished
      structure['unfinished_' + k + '_area'] =
        (structure['unfinished_' + k + '_area'] || 0) + base - finished
      if (base > 0 && (finished === base || finished === 0)) areas.push({ base, level, finished })
    }
    await put('structure', structure, ['card'])
    for (const [i, { base, level, finished }] of areas.entries()) {
      const space = {
        Bsmt: 'Basement',
        '1.0': 'First Floor',
        '2.0': 'Second Floor',
        '3.0': 'Third Floor',
      }[level]
      const key = await put(
        'layout',
        {
          ...blank(
            'space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality',
          ),
          space_type: space,
          space_type_index: String(i + 1),
          size_square_feet: base,
          is_finished: finished > 0,
          is_exterior: false,
        },
        ['card'],
        'layout',
        'layout_' + (i + 1),
      )
      await link('layout_has_structure', key, 'structure')
    }
    const utility = blank(
      'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
    )
    if (field('Primary Heat:') === 'Central Warm Air') utility.heating_system_type = 'Central'
    const plumbing = between('PLUMBING', 'REMODELING AND MODERNIZATION').find((s) =>
      /^TOTAL \d+$/.test(s),
    )
    if (plumbing) utility.plumbing_fixture_count = Number(plumbing.split(' ')[1])
    if (Object.values(utility).some((x) => x !== null)) await put('utility', utility, ['card'])
  }
  const parties = new Map()
  async function party(s, source, sale) {
    const name = clean(s)
    let type, obj
    if (/^[A-Za-z0-9 .'-]+,? (?:LLC|Inc\.?|Corp\.?|LP)$/i.test(name)) {
      type = 'company'
      obj = { name, sunbiz_document_number: null }
    } else {
      const m = /^([A-Z][a-z'-]+), ([A-Z][a-z'-]+)(?: ([A-Z][a-z]*\.?))?$/.exec(name)
      if (!m) return
      type = 'person'
      obj = {
        ...blank(
          'birth_date first_name last_name middle_name prefix_name suffix_name us_citizenship_status veteran_status',
        ),
        last_name: m[1],
        first_name: m[2],
        middle_name: m[3] || null,
      }
    }
    let key = parties.get(name)
    if (!key) {
      key = await put(type, obj, [source], null, type + '_' + (parties.size + 1))
      parties.set(name, key)
    } else if (source === 'transfers' && name === clean(g.owner) && !parties.has('linked:' + name)) {
      await evidence(key, type, source)
      parties.set('linked:' + name, key)
    }
    if (sale) await link('sales_history_has_' + type, sale, key)
    else await link(type + '_has_property', key, 'property')
  }
  await party(g.owner, 'general')
  // Transfer Date & Type in the county register is distinct from the
  // instrument date, recording date and assessor's sale date.
  const sales = r.transfers.filter((t) => ['Ownership Transfer', 'Change Ownership'].includes(t.type))
  let previous = '9999-12-31'
  // A pre-register transfer may have only a dated book/page reference on the PRC.
  for (const v of front.filter((v) => v.x === 600 && v.y <= 180 && /^Bk\/Pg: /.test(v.text))) {
    const bp = /^Bk\/Pg: (\d+), (\d+)$/.exec(v.text)
    const line = front.find((a) => a.x === 600 && Math.abs(a.y - v.y + 10) <= 1)
    const date = line?.text.match(/^(\d\d\/\d\d\/\d{4}) /)?.[1]
    if (bp && date && r.transfers.every((t) => +t.date.split('/').at(-1) > +date.slice(-4)))
      sales.push({ date, book: bp[1], page: bp[2] })
  }
  for (const [i, t] of sales.entries()) {
    const from = t.book
      ? []
      : t.fromParcel
          .split(/<br\s*\/?>/i)
          .map(clean)
          .filter(Boolean)
    check(
      t.book || (from.includes(row.parcelFormat) && from.every((s) => countyId.test(s))),
      'Transfer for another parcel',
    )
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t.date)
    check(m && +m[3] > 1900, 'Missing transfer date')
    const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    check(new Date(date).toISOString().slice(0, 10) === date, 'Invalid transfer date')
    check(date <= previous, 'Unexpected transfer order')
    previous = date
    const obj = { ownership_transfer_date: date },
      sources = [t.book ? 'card' : 'transfers']
    const doc = t.book ? '' : t.instrumentNumber
    check(typeof doc === 'string' && (!doc || /^[0-9-]+$/.test(doc)), 'Invalid instrument number')
    // Only a unique full document match on a single-parcel transfer with
    // matching legal description supports attributing the PRC amount.
    // The PRC prints YYYY-NNNNN. The register uses YYYY0NNNNN.
    const matches = front.filter(
      (v) =>
        v.x === 600 &&
        v.y <= 180 &&
        /^Doc #: \d{4}-\d{5}$/.test(v.text) &&
        v.text.slice(7).replace('-', '0') === doc,
    )
    // The register can show just this from-parcel even when the
    // instrument covers several condo units or a batch of subdivision lots.
    // Exclude unit, fractional-interest, correction and business acquisitions
    // without an explicit allocation on this card.
    const uncertain =
      /\b(?:LLC|INC|LP|LLP|CORP|LTD|TRUST|TRUSTEE)\b|\d+\/\d+|%/i.test(t.to) ||
      /RE-?RECORDED|CORRECTION/i.test(t.instrumentType) ||
      clean(t.to) === clean(t.from)
    if (
      !uncertain &&
      !site.unit_identifier &&
      matches.length === 1 &&
      from.length === 1 &&
      clean(t.legal) === clean(g.legal) &&
      !/(?:\b(?:lots|multiple|parcels|tracts|split|portion)\b|&|;)/i.test(t.legal) &&
      sales.filter((a) => a.instrumentNumber === doc).length === 1
    ) {
      const line = front.find(
        (v) =>
          v.x === 600 && Math.abs(v.y - matches[0].y + 10) <= 1 && /^\d\d\/\d\d\/\d{4} /.test(v.text),
      )
      const amount = line?.text.match(/\$(\d+)$/)?.[1]
      if (+amount >= 1000 && Number.isSafeInteger(+amount)) {
        obj.purchase_price_amount = +amount
        sources.push('card')
      }
    }
    const sale = await put('sales_history', obj, sources, 'sales_history', 'sales_history_' + (i + 1))
    const deedTypes = {
      'Rerecorded Warranty Deed': 'Warranty Deed',
      'Warranty Deed': 'Warranty Deed',
      'Special Warranty Deed': 'Special Warranty Deed',
      'Quit Claim Deed': 'Quitclaim Deed',
      'Quitclaim Deed': 'Quitclaim Deed',
      'Trustee Deed': "Trustee's Deed",
      'Personal Representatives Deed': 'Personal Representative Deed',
    }
    const deed = t.book ? { book: t.book, page: t.page } : {}
    if (doc) deed.instrument_number = doc
    if (Object.hasOwn(deedTypes, t.instrumentType)) deed.deed_type = deedTypes[t.instrumentType]
    if (Object.keys(deed).length) {
      const key = await put('deed', deed, [sources[0]], null, 'deed_' + (i + 1))
      await link('sales_history_has_deed', sale, key)
    }
    await party(t.to, 'transfers', sale)
  }
  const years = new Map()
  function money(s) {
    check(
      typeof s === 'string' && /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s.trim()),
      'Invalid tax value ' + s,
    )
    return Number(s.replace(/[$,]/g, ''))
  }
  function merge(year, fields, source) {
    const v = years.get(year) || {
      obj: {
        tax_year: year,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      sources: new Set(),
    }
    for (const [k, val] of Object.entries(fields)) {
      check(v.obj[k] == null || v.obj[k] === val, 'Conflicting ' + year + ' ' + k)
      v.obj[k] = val
    }
    v.sources.add(source)
    years.set(year, v)
  }
  function valuation(year, land, building, total, source) {
    check(land + building === total, 'Inconsistent assessment')
    merge(
      year,
      {
        property_land_amount: land,
        property_building_amount: building,
        property_assessed_value_amount: total,
      },
      source,
    )
  }
  for (const a of r.assessments)
    valuation(
      +a.taxYear,
      money(a.assessedValueLand),
      money(a.assessedValueImp),
      money(a.assessedValueTot),
      'assessments',
    )
  // PRC may have successive revisions for the same assessment year.
  const cols = new Map()
  for (const v of front.filter((v) => v.y === 214 && /^01\/01\/\d{4}$/.test(v.text))) {
    const y = +v.text.slice(-4),
      prior = cols.get(y)
    if (prior && find(prior, 317) !== find(v.x, 317)) {
      // Keep an earlier valuation separately only when the same card explicitly
      // shows a revised assessment. Do not combine it with the revised levy.
      const previous = years.get(y)
      check(
        previous && previous.obj.property_assessed_value_amount === money(find(prior, 317)),
        'Unexpected assessment revision',
      )
      previous.sources.add('card')
      previous.obj.property_market_value_amount = money(find(prior, 278))
      years.set(y + '_prior', previous)
      years.delete(y)
    }
    cols.set(y, v.x)
  }
  for (const [y, x] of cols) {
    valuation(y, ...[293, 305, 317].map((k) => money(find(x, k))), 'card')
    merge(y, { property_market_value_amount: money(find(x, 278)) }, 'card')
  }
  const rcn = side.filter((v) => v.x === 770 && v.y === 424 && /^\d+$/.test(v.text))
  if (side.some((v) => v.x === 731 && v.y === 424 && v.text === 'RCN') && rcn.length === 1)
    merge(+r.current.taxYear, { building_replacement_cost_amount: +rcn[0].text }, 'card')
  for (const b of r.bills) {
    const city = upper(b.locationAddressLine2).replace(/ ([0-9]{5})$/, ' IN $1')
    r.same(b.locationAddressLine1, city, true)
    for (const suffix of ['Cy', 'Ly']) {
      const y = +b.taxYear - (suffix === 'Ly' ? 1 : 0)
      const gross = money(b['GAv' + suffix + 'CR'])
      if (suffix === 'Ly' && !gross) continue
      const net = money(b[suffix.toLowerCase() + 'NAvCR'])
      const deduction = money(b[suffix.toLowerCase() + 'DedCR'])
      check(gross - deduction === net, 'Inconsistent taxable value')
      merge(
        y,
        {
          property_assessed_value_amount: gross,
          property_taxable_value_amount: net,
          property_exemption_amount: deduction,
          yearly_tax_amount: money(b['NetTaxDue' + suffix + 'CR']),
          millage_rate: Number((10 * money(b['TaxRate' + suffix + 'CR'])).toFixed(5)),
        },
        'tax' + b.taxYear,
      )
    }
  }
  for (const [year, v] of years) {
    const key = await put('tax', v.obj, v.sources, 'tax', 'tax_' + year)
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
