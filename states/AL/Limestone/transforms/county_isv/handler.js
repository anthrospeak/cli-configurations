const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(street, city, state, zip, mail = false) {
  const line = upper(street).replace(/\./g, '')
  const missing =
    /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNDEVELOPED|UNDEFINED|UNDETERMINED|UNNUMBERED|UNLOCATED|TO BE ASSIGNED|NOT APPLICABLE|PLACEHOLDER|NO ADDRESS AVAILABLE|UNAVAILABLE|NOT ASSIGNED|PENDING|NO NAME|NO NUMBER|UNNAMED|TBD|TO BE DETERMINED|VACANT|UNADDRESSED|NOT AVAILABLE|NO (?:SITUS|ADDRESS|STREET)|N\/?A|BOX|TEST|INVALID|MULTIPLE|TBA|MISSING|NOT PROVIDED|UNLISTED|NONAME|NA|CONFIDENTIAL|REDACTED|X{2,})\b/
  const place = upper(city),
    region = upper(state)
  const postal = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  const parsed =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  if (
    !parsed ||
    /^9{5,}$/.test(parsed[1]) ||
    missing.test(line) ||
    missing.test(place) ||
    !/^[A-Z][A-Z '-]+$/.test(place) ||
    (!mail && / (?:AL|TN|GA|FL|MS)$/.test(place)) ||
    !postal ||
    (!mail && !/^35[67]/.test(postal[1])) ||
    !(mail ? /^[A-Z]{2}$/.test(region) : region === 'AL') ||
    /^(?:0+|UNIT|APT|STE|SUITE|X+)$/.test(parsed[3])
  )
    throw invalidSourceRecord;
  const parts = parsed[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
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
  }
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts Pike Vw Park Plz'
      .split(' ')
      .find((s) => upper(s) === (full[parts.at(-1)] || parts.at(-1)))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!suffix && !/^(?:(?:STATE|COUNTY|US|AL) )?(?:HWY|ROAD|RD|HIGHWAY) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: parsed[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: parsed[3] || null,
    route_number: null,
    city_name: place,
    ...(mail ? {} : { county_name: 'Limestone' }),
    state_code: region,
    country_code: 'US',
    postal_code: postal[1],
    plus_four_postal_code: postal[2] === '0000' ? null : postal[2] || null,
  }
}
async function context({ input, writeJson, writeRelationship }, name) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== name ||
    request?.method !== 'GET' ||
    !input.capture_documents?.[name]
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[name],
  )
  async function emit(type, data, id = type) {
    await writeJson(id, data)
    await link(type + '_has_source_http_request', id, 'source_http_request')
    return id
  }
  async function put(type, data, id = type) {
    await emit(type, data, id)
    if (type !== 'property')
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        id,
      )
  }
  return { request, emit, put, link }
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
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized statement page')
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
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(
        0,
        nc,
      ))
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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
          131, 163, 195, 227, 258,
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
// This report uses one deflated content stream per page. Preserve the text runs
// and their positions so a mailing row can never become the property address.
function readPages(bytes) {
  const raw = binary(bytes)
  if (!raw.startsWith('%PDF-') || !raw.trimEnd().endsWith('%%EOF'))
    throw Error('Incomplete card PDF')
  const pages = []
  for (const m of raw.matchAll(/<< \/Length (\d+) \/Filter \/FlateDecode >> stream *\r?\n/g)) {
    const start = m.index + m[0].length
    const content = inflate(bytes.slice(start, start + Number(m[1])))
    const lines = new Map()
    for (const [, x, y, v] of content.matchAll(/([\d.]+) ([\d.]+) Td \(((?:[^()\\]|\\.)*)\) Tj/g)) {
      if (!lines.has(+y)) lines.set(+y, [])
      lines.get(+y).push({ x: +x, text: v.replace(/\\([()\\])/g, '$1') })
    }
    const rows = [...lines]
      .sort(([a], [b]) => b - a)
      .map(([y, cells]) => ({
        y,
        text: (left = 0, right = 612) =>
          clean(
            cells
              .filter((p) => p.x >= left && p.x < right)
              .sort((a, b) => a.x - b.x)
              .map((p) => p.text)
              .join(''),
          ),
      }))
    pages.push(rows)
  }
  if (!pages.length || pages.length !== Number(/\/Type \/Pages [^>]*\/Count (\d+)/.exec(raw)?.[1]))
    throw Error('Incomplete property card pages')
  for (const [i, rows] of pages.entries()) {
    if (!rows.some((row) => row.y < 15 && row.text(500) === i + 1 + ' of ' + pages.length))
      throw invalidSourceRecord;
  }
  return pages
}
function one(rows, re, left = 0, right = 612) {
  const values = rows.map((r) => re.exec(r.text(left, right))).filter(Boolean)
  if (values.length !== 1) throw Error('Expected one card field ' + re)
  return values[0]
}
async function readCard(ctx) {
  const { request, link, put, emit } = await context(ctx, 'card')
  const id = /^https:\/\/isv\.kcsgis\.com\/isvreports\/al\.limestone\/((?!0{16})\d{16})\.PDF$/.exec(
    request.url,
  )?.[1]
  if (!id || Object.keys(request).some((k) => !['method', 'url'].includes(k)))
    throw invalidSourceRecord;
  const [rows, ...pages] = readPages(await ctx.readCaptureBytes('card'))
  const year = Number(one(rows, /^Property Record Card - (2024)$/)[1])
  const parcel = one(rows, /^Parcel Number (\d\d \d\d \d\d \d \d{3} \d{3}\.\d{3})$/, 200, 395)[1]
  if (parcel.replace(/[ .]/g, '') !== id) throw invalidSourceRecord;
  const site = rows
    .filter((row) => row.y > 585 && row.y < 655)
    .map((row) => row.text(395))
    .filter(Boolean)
  const city = /^([A-Z '-]+?)(?:,? (AL))? (35[67]\d{2}(?:-\d{4})?)$/.exec(
    site[2]?.replace(/,$/, ''),
  )
  if (site.length !== 3 || site[0] !== 'Property Address' || !city)
    throw invalidSourceRecord;
  const addr = address(site[1], city[1], city[2] || 'AL', city[3])
  const legalHeader = rows.findIndex((row) => row.text() === 'Brief Legal Description')
  const lotRow = rows.findIndex((row) => row.text().startsWith('Lot:'))
  if (legalHeader < 0 || lotRow <= legalHeader) throw Error('Missing legal section')
  const legal =
    clean(
      rows
        .slice(legalHeader + 1, lotRow)
        .map((row) => row.text())
        .join(' '),
    ) || null
  const units = [...upper(legal).matchAll(/\b(?:UNIT|APT|SUITE) #?([A-Z0-9-]+)\b/g)]
  if (units.some((m) => m[1] !== addr.unit_identifier)) throw Error('Conflicting legal unit')
  const field = (re, left, right) => {
    const value = clean(one(rows, re, left, right)[1])
    return /^(?:0+|UNKNOWN|NONE|NULL)?$/i.test(value) ? null : value
  }
  const subdivisions = [
    field(/^Subdivision\/Plat Name: *(.*)$/, 0, 290),
    field(/^Subdivision\/Plat Name: *(.*)$/, 290, 612),
  ]
  const property = {
    parcel_identifier: parcel.replace(/[ .]/g, ''),
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    subdivision: [...new Set(subdivisions.filter(Boolean))].join(' / ') || undefined,
  }
  if (pages.length) throw Error('Unsupported multipage report')
  const summary = rows.findIndex((r) => r.text() === 'Improvement Summary')
  const end = rows.findIndex((r) => r.text() === 'Extra Features')
  if (
    summary < 0 ||
    end < summary + 2 ||
    rows[summary + 1].text(95, 170) !== 'Year Built' ||
    rows[summary + 1].text(250, 370) !== 'Total Living Area'
  )
    throw invalidSourceRecord;
  // MI and MISCIMP rows have their own schedule and are not buildings.
  const buildings = rows
    .slice(summary + 2, end)
    .filter((r) => !/^(?:MI|MISCIMP)\d+$/.test(r.text(0, 95)))
  if (
    buildings.some((r) => !/^\d+$/.test(r.text(0, 95))) ||
    new Set(buildings.map((r) => r.text(0, 95))).size !== buildings.length
  )
    throw Error('Ambiguous building rows')
  if (buildings.length === 1) {
    const built = buildings[0].text(95, 170)
    if (/^\d{4}$/.test(built) && Number(built) > 1700 && Number(built) <= year)
      property.property_structure_built_year = Number(built)
  }
  const areas = buildings.map((r) => r.text(250, 370).replace(/,/g, ''))
  if (areas.length && areas.every((a) => /^[1-9]\d+$/.test(a)))
    property.livable_floor_area = String(areas.reduce((sum, area) => sum + Number(area), 0))
  await put('property', property)
  await put('normalized_address', addr)
  const description = upper(legal)
    .replace(/SDLOT /g, 'SD LOT ')
    .replace(/(\d)SEC /g, '$1 SEC ')
  const sections = new Set(
    [...description.matchAll(/\bSEC(?:TION)? (\d{1,2})\b/g)].map((m) => m[1]),
  )
  const survey = /\bSEC(?:TION)? (\d{1,2}) T?(\d{1,2}[NS]?) R?(\d{1,2}[EW]?)N?$/.exec(description)
  const section = sections.size === 1 ? [...sections][0] : null
  const plat = /\bLOT (\d+[A-Z]?) BLK (\d+[A-Z]?)\b/.exec(description)
  const seen = new Set()
  for (const i of [1, 2]) {
    let lot = i === 1 ? field(/^Lot: *(.*)$/, 0, 290) : field(/^Lot: *(.*)$/, 290, 612)
    let block = i === 1 ? field(/^Block: *(.*)$/, 0, 290) : field(/^Block: *(.*)$/, 290, 612)
    if (i === 1 && plat) {
      if ((lot && lot !== plat[1]) || (block && block !== plat[2])) throw invalidSourceRecord;
      lot = plat[1]
      block = plat[2]
    }
    if (!lot && !block && !(i === 1 && section)) continue
    const loc = {
      lot,
      block,
      section,
      township: survey?.[2] || null,
      range: survey?.[3] || null,
    }
    if (seen.size && !seen.has(JSON.stringify(loc))) throw Error('Multiple distinct lot locations')
    if (!seen.has(JSON.stringify(loc))) await put('location', loc, 'location_' + i)
    seen.add(JSON.stringify(loc))
  }
  if (!seen.size)
    await put('location', { lot: null, block: null, section: null, township: null, range: null })
  return { rows, year, link, put, emit, original_url: request.url, id }
}
function owners(owner) {
  const value = upper(owner)
  if (!value) return []
  if (
    /\b(?:LLC|INC|CORP|LTD|LP|COMPANY|BANK|CORPORATION|PARTNERSHIP)\.?$/.test(value) &&
    !value.includes(' C/O ')
  )
    return [['company', { name: clean(owner), sunbiz_document_number: null }]]
  if (
    /\b(?:TRUST|ESTATE|HEIRS|ET AL|TR|INC|LLC|CO|BANK|CORP|LTD|CHURCH|CITY|COUNTY|STATE|ASSOCIATION|PROPERTIES|PARTNERS|AUTHORITY|LAND|FAMILY|COMPANY|UNKNOWN|JR|SR|II|III|IV|AND|OR|INVESTMENTS|ENTERPRISES|SCHOOL|DEPARTMENT|BOARD|HOUSING|UNIVERSITY|FOUNDATION|REALTY|MINISTRIES|BAPTIST)\b/.test(
      value,
    )
  )
    return []
  const names = value.split(' & ')
  if (
    names.some((n) => !/^([A-Z]{2,}) ([A-Z]{2,})( [A-Z]+)?$/.test(n)) ||
    new Set(names).size !== names.length
  )
    return []
  return names.map((n) => {
    const [last_name, first_name, middle_name = null] = n
      .split(' ')
      .map((s) => s[0] + s.slice(1).toLowerCase())
    return [
      'person',
      {
        last_name,
        first_name,
        middle_name,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ]
  })
}
async function emitOwners(rows, emit, link) {
  const lines = rows
    .filter((r) => r.y > 585 && r.y < 655)
    .map((r) => r.text(0, 200))
    .filter(Boolean)
  if (lines[0] !== 'Owner Name and Mailing Address' || lines.length < 4) return
  const people = owners(lines.slice(1, -2).join(' '))
  if (!people.length) return
  const city = /^([A-Z '-]+), ([A-Z]{2}) *(\d{5}(?:-\d{4})?)$/.exec(lines.at(-1))
  let mail
  if (city) {
    try {
      mail = address(lines.at(-2), city[1], city[2], city[3], true)
    } catch {
      // Unsupported mail formats stay on the card.
    }
  }
  if (mail) await emit('normalized_address', mail, 'normalized_address_mail')
  for (const [i, [type, fields]] of people.entries()) {
    const key = await emit(type, fields, type + '_' + i)
    await link(type + '_has_property', key, 'property')
    if (mail) await link(type + '_has_mailing_address', key, 'normalized_address_mail')
  }
}
async function mapPreparedRecord(ctx) {
  const { rows, year, link, put, emit, original_url, id } = await readCard(ctx)
  await emitOwners(rows, emit, link)
  const dollars = (re) => Number(one(rows, re, 200, 395)[1].replace(/,/g, ''))
  const land = dollars(/^Land Value: \$([\d,]+)$/)
  const improvements = dollars(/^Improvement Value: \$([\d,]+)$/)
  const misc = dollars(/^Misc\. Improvement Value: \$([\d,]+)$/)
  const total = dollars(/^Total Value: \$([\d,]+)$/)
  if (land + improvements + misc !== total || !Number.isSafeInteger(total))
    throw Error('Card values do not reconcile')
  await put('tax', {
    tax_year: year,
    property_land_amount: land,
    property_building_amount: improvements + misc,
    property_market_value_amount: total,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  })
  await put('file', {
    name: 'Limestone County ' + year + ' property record card ' + id,
    file_format: 'pdf',
    original_url,
  })
  await put('parcel', { parcel_identifier: id })
  const area = (pattern) => Number(one(rows, pattern, 395, 612)[1].replace(/,/g, ''))
  const acres = area(/^Acres: ([\d,.]+)$/)
  const sqft = area(/^Square Feet: ([\d,.]+)$/)
  if (![acres, sqft].every(Number.isFinite)) throw Error('Invalid land area')
  // The printed areas can differ. Do not invent a conversion where they disagree.
  if ((acres || sqft) && !(acres && sqft && Math.abs(acres - sqft / 43560) > 0.051))
    await put('lot', {
      lot_size_acre: acres || undefined,
      lot_area_sqft: Math.round(sqft) || null,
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
