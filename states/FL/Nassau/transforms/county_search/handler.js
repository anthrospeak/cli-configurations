import { load } from 'cheerio'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const origin = 'https://search.ncpafl.com'
function path(id) {
  // The appraiser's key puts range, township direction and township before section.
  if (typeof id !== 'string' || !/^\d{2}[0-9A-Z]{2}\d{2}[A-Z0-9]{12}$/.test(id) || /^0+$/.test(id))
    throw invalidSourceRecord;
  return '/parcel/' + id.slice(4, 6) + ' ' + id[3] + ' ' + id[2] + id.slice(0, 2) + id.slice(6)
}
const parcelUrl = (id) => origin + path(id).replaceAll(' ', '%20')
function street(s) {
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AV|AVE|BLVD|BND|CIR|CRES|CT|CV|DR|HWY|LN|LOOP|PATH|PKWY|PL|PT|RD|RUN|ST|TER|TRCE|TRL|WAY|XING|WALK|PASS|SQ|GLN|LNDG|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |SUITE |STE |# ?)?([A-Z0-9-]+))?$/.exec(
      s,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:X+|0+|NA|TBA|TBD|NONE|NULL|UNK|TEST|PRIVATE|PENDING|NO STREET|NO NAME|NO ADDRESS|NO CITY|NOT AVAILABLE|UNKNOWN|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNNAMED|NOT ASSIGNED|CONFIDENTIAL|MASKED|EXEMPT|VACANT|REDACTED|WITHHELD|UNIT|APT|STE|SUITE|PO BOX|MULTIPLE|INVALID|MISSING|NOT PROVIDED|UNLISTED|UNDEFINED|NOT APPLICABLE|NOT KNOWN|NO SITUS|NO LOCATION|ADDRESS|NONAME|TO BE ASSIGNED|UNDEVELOPED|UNDISCLOSED|UNIDENTIFIED)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(?:ST|RD|DR|CT|BLVD|AVE|LN|WAY|PL) \d|\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(m[3]) ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4] === 'AV' ? 'Ave' : m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'FL',
    country_code: 'US',
    route_number: null,
  }
}
function parcel($) {
  const pin = clean($('h1').text()).match(
    /^Parcel (\d\d-[A-Z0-9]{2}-\d\d-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})$/,
  )?.[1]
  if (!pin || $('h1').length !== 1) throw invalidSourceRecord;
  const id = pin.replaceAll('-', '')
  const table = $('.parcel-detail table.grid-1d')
  const refs = $('a[href$="/print"]')
  if (table.length !== 1 || refs.length !== 1 || refs.attr('href') !== path(id) + '/print')
    throw invalidSourceRecord;
  const fields = {}
  table.find('tr').each((_, r) => {
    const label = clean($(r).find('th').text()),
      cell = $(r).find('td')
    if (
      !label ||
      Object.hasOwn(fields, label) ||
      cell.length !== 1 ||
      (label === 'Situs Address' && cell.find('br').length)
    )
      throw invalidSourceRecord;
    fields[label] = clean(cell.text())
  })
  const line = fields['Situs Address']
  if (
    !line ||
    $('title').length !== 1 ||
    clean($('title').text()) !== line + ' - ' + pin + ' - Nassau County'
  )
    throw invalidSourceRecord;
  const site = { ...street(line.toUpperCase()), county_name: 'Nassau' }
  const legal = clean($('section.legal').clone().find('h2').remove().end().text()) || null
  const use = fields['Use Code']?.match(/^(\d{4}): /)?.[1]
  if (!use) throw Error('Missing Nassau use code')
  const unit = legal?.match(/^UNIT\s+#?([A-Z0-9-]+)\b/i)?.[1]
  if (
    unit &&
    (/^(?:UNITS? [^ ]+ (?:AND|&|THRU|TO) |UNITS? [^ ]+,)/i.test(legal) ||
      (legal.match(/\bUNIT\s+#?[A-Z0-9-]+/gi) || []).length !== 1)
  )
    throw invalidSourceRecord;
  if (
    (use.startsWith('04') && (!site.unit_identifier || /^UNITS\b/.test(legal))) ||
    (unit && unit !== site.unit_identifier) ||
    (site.unit_identifier && !/(?:UNIT |APT |SUITE |STE |# ?)[A-Z0-9-]+$/i.test(line) && !unit)
  )
    throw invalidSourceRecord;
  const paths = new Set()
  $('a[href^="/trims/"]').each((_, a) => {
    const href = $(a).attr('href')
    if (!/^\/trims\/20\d{2}\//.test(href) || href.slice(12) !== pin)
      throw invalidSourceRecord;
    paths.add(href)
  })
  if (!paths.size) throw Error('No linked Nassau tax notice')
  const noticeUrl = origin + [...paths].sort().pop()
  return { id, site, legal, fields, use, pin, noticeUrl }
}
function numeric(s) {
  if (
    !/^(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/.test(s) ||
    !s ||
    !Number.isFinite(Number(s.replaceAll(',', '')))
  )
    throw Error('Unexpected number ' + s)
  return Number(s.replaceAll(',', ''))
}
function amount(s) {
  if (!s.startsWith('$')) throw Error('Expected dollar value')
  return numeric(s.slice(1))
}
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1)
  }
  function tree(lengths) {
    const codes = []
    let code = 0
    for (let len = 1; len <= 15; len++) {
      const table = []
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i
      })
      codes[len] = table
      code *= 2
    }
    return () => {
      let n = 0
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1)
        if (codes[i][n] !== undefined) return codes[i][n]
      }
      throw Error('Invalid PDF Huffman code')
    }
  }
  const out = []
  function append(c) {
    if (out.length >= 262144 || c === undefined) throw Error('Invalid or oversized statement page')
    out.push(c)
  }
  let final
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 3) throw Error('Reserved block type')
    if (!type) {
      pos = (pos + 7) & ~7
      let n = bits(16)
      if (bits(16) !== 65535 - n) throw Error('Stored block length')
      while (n--) append(bits(8))
      continue
    }
    let literal, distance
    if (type === 1) {
      literal = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
        }
      }
      literal = tree(lengths.slice(0, nl))
      distance = tree(lengths.slice(nl))
    }
    for (;;) {
      const k = literal()
      if (k === 256) break
      if (k < 256) {
        append(k)
        continue
      }
      if (k > 285) throw Error('Invalid length')
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      for (let i = 0; i < size; i++) append(out[out.length - back])
    }
  } while (!final)
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// The tax notice has separate owner and situs blocks. Read the first page's
// encoded text through its own ToUnicode map, never the mailing label.
function noticeAddress(bytes, pin, line) {
  if (!bytes.length || bytes.length > 4000000) throw Error('Unexpected notice size')
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !/%%EOF\s*$/.test(pdf)) throw Error('Incomplete notice')
  function object(id) {
    if (!id) throw invalidSourceRecord;
    const start = '\n' + id + ' 0 obj\n'
    const i = pdf.indexOf(start)
    const j = pdf.indexOf('\nendobj', i)
    if (i < 0 || j < i || i !== pdf.lastIndexOf(start)) throw Error('Ambiguous notice object')
    return pdf.slice(i + start.length, j)
  }
  function stream(id) {
    const obj = object(id)
    const header = /^<<\s*\/Filter\/FlateDecode\s+\/Length (\d+)\s*>>\nstream\n/.exec(obj)
    if (!header || +header[1] > 65536) throw Error('Unexpected notice stream')
    const data = obj.slice(header[0].length, header[0].length + Number(header[1]))
    if (obj.slice(header[0].length + data.length).trim() !== 'endstream')
      throw Error('Truncated notice stream')
    return inflate(Uint8Array.from(data, c => c.charCodeAt(0)))
  }
  const page = object(pdf.match(/\/Type\/Pages\s+\/Count \d+\s+\/Kids \[(\d+) 0 R/)?.[1])
  const font = object(page.match(/\/F (\d+) 0 R/)?.[1])
  const map = stream(font.match(/\/ToUnicode (\d+) 0 R/)?.[1])
  const range = map.match(/1 beginbfrange\s+<0000> <([\da-f]{4})> \[([\s\S]*?)\]\s+endbfrange/i)
  if (!range) throw Error('Unknown notice character map')
  const chars = Array.from(range[2].matchAll(/<([\da-f]{4})>/gi), m => String.fromCharCode(parseInt(m[1], 16)))
  if (chars.length !== parseInt(range[1], 16) + 1) throw Error('Incomplete character map')
  const content = stream(page.match(/\/Contents (\d+) 0 R/)?.[1])
  const lines = []
  const escapes = { n: '\n', r: '\r', b: '\b', t: '\t', f: '\f' }
  for (const m of content.matchAll(/^\((.*)\)Tj$/gm)) {
    const raw = m[1].replace(/\\([nrtbf()\\])/g, (_, c) => escapes[c] ?? c)
    let value = ''
    for (let i = 0; i < raw.length; i += 2)
      value += chars[raw.charCodeAt(i) * 256 + raw.charCodeAt(i + 1)] ?? '\uFFFD'
    lines.push(clean(value))
  }
  const i = lines.indexOf('SITUS ADDRESS')
  if (i < 0 || i !== lines.lastIndexOf('SITUS ADDRESS') ||
      lines[i + 1] !== line || lines[i + 3] !== 'Parcel Number: ' + pin)
    throw invalidSourceRecord;
  const city = /^([A-Z][A-Z .'-]+) FL (\d{5})(?:-(\d{4}))?$/.exec(lines[i + 2])
  if (!city || /\b(?:UNKNOWN|NONE|UNAVAILABLE|TBD|NULL|REDACTED|UNASSIGNED|N\/A|X+)\b/.test(city[1]) || city[2] === '00000')
    throw Error('Invalid notice locality')
  return { city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] ?? null }
}

async function mapPreparedRecord({ input, readCaptureBytes, readCapture, writeRelationship, writeJson }) {
  const $ = load(await readCapture('parcel'))
  const { id, fields, site, legal, use, pin, noticeUrl } = parcel($)
  const caps = input.captures
  const req = caps.captures[0]?.request
  if (
    caps.captures.length !== 2 ||
    caps.captures[0].name !== 'parcel' ||
    (caps.request_identifier != null && caps.request_identifier !== id) ||
    req?.url !== parcelUrl(id) ||
    caps.sourceUrl !== req.url ||
    req.method !== 'GET' ||
    Object.keys(req.multiValueQueryString ?? {}).length
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  const notice = caps.captures[1]
  if (notice.name !== 'notice' || notice.type !== 'pdf' ||
      notice.request?.url !== noticeUrl || notice.request.method !== 'GET' ||
      Object.keys(notice.request.multiValueQueryString ?? {}).length)
    throw Error('Unexpected notice request')
  Object.assign(site, noticeAddress(readCaptureBytes('notice'), pin, fields['Situs Address']))
  await writeJson('source_http_request_notice', notice.request)
  await link('source_http_request_has_source_document', 'source_http_request_notice', input.capture_documents.notice)
  await writeJson('normalized_address', site)
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_notice')
  await emit('file', {
    name: 'Nassau County Property Appraiser parcel ' + id,
    original_url: req.url,
  })
  function rows(table, headings) {
    const cells = (el, tag) =>
      $(el)
        .find(tag)
        .toArray()
        .map((c) => clean($(c).text()))
    if (table.length !== 1 || cells(table[0], 'thead th').join('|') !== headings)
      throw Error('Unexpected table ' + headings)
    return table
      .find('tbody tr')
      .toArray()
      .map((r) => {
        const row = cells(r, 'td')
        if (row.length !== headings.split('|').length) throw invalidSourceRecord;
        return row
      })
  }
  const land = $('.land table').length
    ? rows(
        $('.land table'),
        'Code|Description|Zone|Front|Depth|Units|Rate/Unit|Acreage|Total Adj|Value',
      )
    : []
  const zones = [...new Set(land.map((x) => x[2]).filter(Boolean))]
  const buildings = $('.building-data')
    .toArray()
    .map((node) => {
      const b = $(node)
      const header = rows(b.find('table').first(), 'Heated Sq Ft|Year Built|Value')
      if (header.length !== 1) throw Error('Ambiguous building heading')
      const year = Number(header[0][1])
      return { b, year: Number.isInteger(year) && year >= 1700 && year <= 2100 ? year : undefined }
    })
  const classes = {
    '00': 'VacantLand',
    '01': 'SingleFamily',
    '02': 'MobileHome',
    '03': 'MultipleFamily',
    '04': 'Condominium',
    '05': 'Cooperative',
    '06': 'Retirement',
    '07': 'MiscellaneousResidential',
    '08': 'MultipleFamily',
    '09': 'ResidentialCommonElementsAreas',
  }
  const code = use.slice(0, 2)
  const category = classes[code]
  const usage = category
    ? 'Residential'
    : /^5[4-9]$/.test(code)
      ? 'TimberLand'
      : /^[56]/.test(code)
        ? 'Agricultural'
        : /^[1-3]/.test(code)
          ? 'Commercial'
          : /^4/.test(code)
            ? 'Industrial'
            : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: category || 'LandParcel',
    property_usage_type: usage,
    property_legal_description_text: legal,
    subdivision: fields.Subdivision || undefined,
    ownership_estate_type: ['Condominium', 'Cooperative'].includes(category) ? category : undefined,
    structure_form: category === 'MobileHome' ? 'MobileHome' : undefined,
    property_structure_built_year: buildings.length === 1 ? buildings[0].year : undefined,
    build_status: buildings.some((x) => x.year)
      ? 'Improved'
      : category === 'VacantLand'
        ? 'VacantLand'
        : undefined,
    zoning: zones.length === 1 ? zones[0] : undefined,
  })
  await link('property_has_file', 'property', 'file')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: fields.Township || null,
    range: fields.Range || null,
    section: fields.Section || null,
    lot: legal?.match(/\bLOTS? ([A-Z0-9]+(?: THRU [A-Z0-9]+)?)\b/i)?.[1] || null,
    block: legal?.match(/\b(?:BLOCK|BLK) ([A-Z0-9]+)\b/i)?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const parties = new Map()
  async function identify(raw) {
    const who = clean(raw)
    if (parties.has(who)) return parties.get(who)
    if (
      !who ||
      /\b(?:TRUST|TRUSTEE|TRUSTEES|TR|ESTATE|EST|ET|ETAL|HEIRS|FAMILY|STATE OF|EXEMPT|REDACTED|UNKNOWN|CONFIDENTIAL|MULTIPLE|UNAVAILABLE|AND|OR)\b|[&/()]/.test(
        who,
      )
    )
      return
    let type, data
    if (/^[A-Z0-9][A-Z0-9 '.,-]+ (LLC|INC|LP|CORP|LTD|CORPORATION)\.?$/.test(who)) {
      type = 'company'
      data = { name: who, sunbiz_document_number: null }
    } else if (
      !/\b(?:JR|SR|II|III|IV)\b/.test(who) &&
      /^[A-Z][A-Z'-]+ [A-Z][A-Z'-]+(?: [A-Z][A-Z'-]*)?$/.test(who) &&
      !/\b(?:LLC|LP|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|VENTURE|VNTR|BANK|ASSOCIATES|ENTERPRISES|ASSOCIATION|DEVELOPMENT|INVESTMENTS|PROPERTIES|HOMES|CONSTRUCTION|HOLDINGS|LAND|PARTNERS|REALTY|GROUP|FOUNDATION|HOUSING|MULTI|SCHOOL|COUNTY|CITY|CHURCH|BUILDERS|AUTHORITY|UNITED|FLORIDA|DEPARTMENT|DISTRICT|PUBLIC|FINANCIAL|SERVICES|REAL|BUILDING)\b/.test(
        who,
      )
    ) {
      const [last_name, first_name, middle_name] = who
        .split(' ')
        .map((v) => v.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase()))
      type = 'person'
      data = {
        last_name,
        first_name,
        middle_name: middle_name || null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    } else return
    const name = type + '_' + (parties.size + 1)
    await emit(type, data, name)
    parties.set(who, { type, name })
    return { type, name }
  }
  for (const el of $('.ownership > div').toArray()) {
    const block = $(el).clone()
    const lines = block.find('p').clone()
    lines.find('br').replaceWith('|')
    block.find('p').remove()
    block.find('br').replaceWith('|')
    const owners = clean(block.text()).split('|').map(clean).filter(Boolean)
    const mail = clean(lines.text()).match(
      /^([^|]+)\|([A-Z][A-Z '-]+), ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/,
    )
    let address
    if (
      mail &&
      mail[4] !== '00000' &&
      !/UNKNOWN|REDACTED|UNAVAILABLE|CONFIDENTIAL|WITHHELD|MASKED/.test(mail[2]) &&
      /^(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])$/.test(
        mail[3],
      )
    ) {
      try {
        const line = mail[1]
          .replace(/ ROAD$/, ' RD')
          .replace(/ AVENUE$/, ' AVE')
          .replace(/ WEST /, ' W ')
        address = {
          ...street(line),
          city_name: mail[2],
          state_code: mail[3],
          postal_code: mail[4],
          plus_four_postal_code: mail[5] || null,
        }
      } catch {
        /* Unsupported mailing format. Never substitute for situs. */
      }
    }
    for (const owner of new Set(owners)) {
      const party = await identify(owner)
      if (!party) continue
      await link(party.type + '_has_property', party.name, 'property')
      if (address) {
        const key = 'normalized_address_mail_' + party.name
        await emit('normalized_address', address, key)
        await link(party.type + '_has_mailing_address', party.name, key)
      }
    }
  }
  const lot = {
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
  }
  const acres = numeric(fields.Acreage)
  if (acres > 0) {
    lot.lot_size_acre = acres
    lot.lot_area_sqft = Math.round(acres * 43560)
  }
  if (land.length === 1) {
    const front = numeric(land[0][3]),
      depth = numeric(land[0][4])
    if (Number.isInteger(front) && front > 0) lot.lot_length_feet = front
    if (Number.isInteger(depth) && depth > 0) lot.lot_width_feet = depth
  }
  if (buildings.length) {
    const structure = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    structure.number_of_buildings = buildings.length
    const index = {}
    for (const { b } of buildings) {
      const number = Number(clean(b.prev('h3').text()).match(/^Building # (\d+)$/)?.[1])
      if (!number) throw Error('Missing building number')
      const parts = b.find('.se table').length
        ? rows(b.find('.se table'), 'Type|Description|Code|Details')
        : []
      const values = (type) => parts.filter((x) => x[0] === type)
      const detail = (type) => (values(type).length === 1 ? values(type)[0][3] : null)
      if (buildings.length === 1) {
        const stories = Number(detail('STR'))
        if (stories > 0 && Number.isFinite(stories)) structure.number_of_stories = stories
        structure.primary_framing_material =
          { 'WOOD FRAME': 'Wood Frame', 'STEEL FRAME': 'Steel Frame' }[detail('FR')] || null
        structure.roof_material_type =
          { 'MODULAR MT': 'Metal', 'COMP SHNGL': 'Composition', METAL: 'Metal', TILE: 'Tile' }[
            detail('RC')
          ] || null
        structure.roof_design_type =
          { GABLE: 'Gable', HIP: 'Hip', FLAT: 'Flat' }[detail('RS')] || null
        structure.exterior_wall_material_primary =
          {
            'AL SIDING': 'Metal Siding',
            'PREFIN MTL': 'Metal Siding',
            'HARDIE BRD': 'Fiber Cement Siding',
            VINYL: 'Vinyl Siding',
            STUCCO: 'Stucco',
            BRICK: 'Brick',
          }[detail('EW')] || null
        structure.interior_wall_surface_material_primary =
          { DRYWALL: 'Drywall', PLASTER: 'Plaster' }[detail('IW')] || null
        structure.flooring_material_primary =
          { CARPET: 'Carpet', 'SHT VINYL': 'Sheet Vinyl', LAMINATE: 'Laminate' }[detail('IF')] ||
          null
        if (detail('CVWSLS') === 'OCEAN') lot.view = 'OceanView'
        const utility = {
          cooling_system_type: null,
          heating_system_type: null,
          public_utility_type: null,
          sewer_type: null,
          water_source_type: null,
          plumbing_system_type: null,
          plumbing_system_type_other_description: null,
          electrical_panel_capacity: null,
          electrical_wiring_type: null,
          hvac_condensing_unit_present: null,
          electrical_wiring_type_other_description: null,
          solar_panel_type: null,
          solar_panel_type_other_description: null,
          smart_home_features: null,
          smart_home_features_other_description: null,
          hvac_unit_condition: null,
          hvac_unit_issues: null,
        }
        if (detail('AC') === 'CENTRAL') utility.cooling_system_type = 'CentralAir'
        if (detail('HT') === 'AIR DUCTED') utility.heating_system_type = 'Central'
        if (utility.cooling_system_type || utility.heating_system_type) {
          await emit('utility', utility)
          await link('property_has_utility', 'property', 'utility')
        }
      }
      // Both finish and exterior are mandatory booleans. Only explicit area codes support both.
      const areas = b.find('.subareas table')
      if (areas.length) {
        for (const [j, [code, gross]] of rows(
          areas,
          'Type|Gross Area|Percent of Base|Adjusted Area',
        ).entries()) {
          const title = areas.find('tbody tr').eq(j).find('abbr').attr('title')
          const def = {
            FOP: ['F OPN PRCH', 'Open Porch', true],
            FSP: ['F SCRN PCH', 'Screened Porch', true],
            UCP: ['UNF CARPT', 'Carport', false],
          }[code]
          if (!def || title !== def[0]) continue
          const [, space, finished] = def
          const n = (index[space] = (index[space] || 0) + 1)
          const layout = {
            space_type: null,
            space_type_index: null,
            flooring_material_type: null,
            size_square_feet: null,
            has_windows: null,
            window_design_type: null,
            window_material_type: null,
            window_treatment_type: null,
            is_finished: null,
            furnished: null,
            paint_condition: null,
            flooring_wear: null,
            clutter_level: null,
            visible_damage: null,
            countertop_material: null,
            cabinet_style: null,
            fixture_finish_quality: null,
            design_style: null,
            natural_light_quality: null,
            decor_elements: null,
            pool_type: null,
            pool_equipment: null,
            spa_type: null,
            safety_features: null,
            view_type: null,
            lighting_features: null,
            condition_issues: null,
            is_exterior: null,
            pool_condition: null,
            pool_surface_type: null,
            pool_water_quality: null,
          }
          Object.assign(layout, {
            building_number: number,
            space_type: space,
            space_type_index: String(n),
            size_square_feet: numeric(gross),
            is_exterior: true,
            is_finished: finished,
          })
          const key = 'layout_' + number + '_' + (j + 1)
          await emit('layout', layout, key)
          await link('property_has_layout', 'property', key)
        }
      }
    }
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  if (Object.values(lot).some((v) => v != null)) {
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  const values = $('.values table.grid-transposed')
  if (values.length !== 1) throw Error('Expected one assessment table')
  const years = values
    .find('thead th')
    .toArray()
    .slice(1)
    .map((th) => Number(clean($(th).text()).match(/^((?:19|20)\d{2}) Certified Values$/)?.[1]))
  if (!years.length || years.some((y) => !y) || new Set(years).size !== years.length)
    throw invalidSourceRecord;
  const data = {}
  values.find('tbody tr').each((_, row) => {
    const key = clean($(row).find('th').text())
      .replace(/^\([+=-]\) /, '')
      .replace(/ \*+$/, '')
    const amounts = $(row)
      .find('td')
      .toArray()
      .map((x) => amount(clean($(x).text())))
    if (Object.hasOwn(data, key) || amounts.length !== years.length)
      throw invalidSourceRecord;
    data[key] = amounts
  })
  for (const [i, year] of years.entries()) {
    const get = (key) => data[key][i]
    const assessed = get('County Assessed Value'),
      taxable = get('County Taxable Value'),
      exempt = get('Non-school Exemptions')
    const school = get('School Taxable Value'),
      ag = get('Agricultural Classification')
    if (
      Math.max(0, assessed - exempt) !== taxable ||
      Math.max(0, get('School Assessed Value') - get('School Exemptions')) !== school
    )
      throw Error('Conflicting exemptions and taxable values')
    const name = 'tax_' + year
    const hx = year === Math.max(...years) && /\bHX: Homestead\b/.test(fields.Exemptions)
    await emit(
      'tax',
      {
        tax_year: year,
        property_land_amount: get('Land Value'),
        property_building_amount: get('Improved Value'),
        property_market_value_amount: get('Market Value'),
        property_assessed_value_amount: assessed,
        property_taxable_value_amount: taxable,
        county_taxable_value_amount: taxable,
        property_exemption_amount: exempt,
        school_taxable_value_amount: school,
        agricultural_valuation_amount: ag || undefined,
        homestead_cap_loss_amount: hx ? get('SOH or Non-Hx* Capped Savings') : undefined,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      name,
    )
    await link('property_has_tax', 'property', name)

    for (const [label, kind, total, base] of [
      ['County', 'County', exempt, taxable],
      ['School', 'School District', get('School Exemptions'), school],
    ]) {
      const jurisdiction = 'tax_jurisdiction_' + label.toLowerCase()
      if (!i)
        await emit(
          'tax_jurisdiction',
          {
            jurisdiction_name: label === 'County' ? 'Nassau County' : null,
            jurisdiction_type: kind,
          },
          jurisdiction,
        )
      await link('tax_has_tax_jurisdiction', name, jurisdiction)
      if (total > 0) {
        const exemption = 'tax_exemption_' + label.toLowerCase() + '_' + year
        await emit(
          'tax_exemption',
          { tax_year: year, exemption_value: total, taxable_value_amount: base },
          exemption,
        )
        await link('tax_jurisdiction_has_tax_exemption', jurisdiction, exemption)
      }
    }
    if (year === Math.max(...years)) {
      for (const [raw, type] of [
        ['HX: Homestead', 'Homestead'],
        ['HB: Homestead Banded', 'Add. Homestead'],
        ['SX: Senior Homestead', 'Senior'],
      ]) {
        if (!fields.Exemptions?.includes(raw)) continue
        const key = 'tax_exemption_' + raw.slice(0, 2).toLowerCase()
        await emit('tax_exemption', { tax_year: year, exemption_type: type }, key)
        await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction_county', key)
      }
    }
  }
  const sales = $('.sale table')
  const history = sales.length
    ? rows(sales, 'Instrument /Official Record|Date|Q/U|V/I|Sale Price|Grantor|Grantee')
    : []

  const seen = new Set()
  for (const [
    i,
    [ref, date, qualification, condition, price, grantor, grantee],
  ] of history.entries()) {
    const record = ref.match(/^([A-Z0-9]+) (\d+)\/(\d+)$/)
    if (
      !record ||
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      date < '1800-01-01' ||
      date === '1899-12-30' ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      (i && date > history[i - 1][1])
    )
      throw invalidSourceRecord;
    const [, kind, book, page] = record
    const href = sales.find('tbody tr').eq(i).find('td').first().find('a').attr('href')
    if (seen.has(book + '/' + page) || (href && !href.endsWith('&book=' + book + '&page=' + page)))
      throw Error('Duplicate or conflicting recording')
    seen.add(book + '/' + page)
    const aggregate = /\b(?:MULTI[- ]?PARCEL|MULTIPLE PARCELS|AGGREGATE|BULK SALE)\b/i.test(
      sales.find('tbody tr').eq(i).text(),
    )
    const name = 'sales_history_' + (i + 1)
    await emit(
      'sales_history',
      {
        ownership_transfer_date: date,
        purchase_price_amount: price && !aggregate ? amount(price) : undefined,
      },
      name,
    )

    await link('property_has_sales_history', 'property', name)
    const deed = 'deed_' + (i + 1)
    const deed_type = {
      WD: 'Warranty Deed',
      QC: 'Quitclaim Deed',
      SW: 'Special Warranty Deed',
      PR: 'Personal Representative Deed',
    }[kind]
    await emit('deed', { book, page, deed_type }, deed)
    await link('sales_history_has_deed', name, deed)
    await link('deed_has_file', deed, 'file')
    for (const party of new Set([grantor, grantee])) {
      const owner = await identify(party)
      if (owner) await link('sales_history_has_' + owner.type, name, owner.name)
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
