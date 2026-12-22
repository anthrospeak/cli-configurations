import { load } from 'cheerio'
const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const missing =
  /\b(?:ADDRESS|UNASSIGNED|UNNAMED|UNK|UNKNOWN|UNAVAILABLE|UNDEFINED|UNDETERMINED|NO NAME|NO SITUS|NO STREET|PENDING|NOT ASSIGNED|NOT AVAILABLE|MULTIPLE|VARIOUS|VACANT|NONE|NULL|REDACTED|SUPPRESSED|TBD|TBA|TEST|N\/?A|P ?O BOX|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes =
  'Aly Ave Bch Blvd Brk Cir Cmn Ct Cv Dr Ext Grn Hbr Hl Hts Hwy Ln Loop Mall Mdw Mews Park Path Pkwy Pl Plz Pt Rd Rdg Row Run Sq St Ter Tpke Trl Walk Way Xing'.split(
    ' ',
  )
function site(line, municipality, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9' -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    missing.test(line) ||
    /^9{4,}$/.test(m[1]) ||
    (m[3] && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(m[3]))
  )
    throw Error('Invalid situs or unit')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes.find((s) => s.toUpperCase() === last)
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (
    !suffix ||
    !/[A-Z]/.test(parts.join('')) ||
    parts.some(
      (x) =>
        direction.test(x) || /^(UNIT|APT|STE|SUITE|BLDG|LOT|FL|RM)$/.test(x),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: city,
    municipality_name: municipality,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'CT',
    country_code: 'US',
    county_name: 'Western Connecticut Planning Region',
  }
}
// New Milford's assessor database, using its own parcel identifier (PID).
const url = 'https://gis.vgsi.com/newmilfordct/Parcel.aspx'
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,7}$/.test(id)
function parcel($, id) {
  function one(name) {
    const el = $('[id="' + name + '"]')
    if (el.length !== 1) throw Error('Missing or repeated ' + name)
    return el
  }
  const field = (name) => clean(one('MainContent_' + name).text())
  const street = field('lblLocation')
  if (
    !valid(id) ||
    clean(one('lblTownName').text()) !== 'NEW MILFORD,CT' ||
    field('lblPid') !== id ||
    one('MainContent_hdnPid').val() !== id ||
    field('lblTab1Title') !== street ||
    field('lblBldCount') !== '1' ||
    field('lblUseCodeDescription') !== 'SINGLE FAMILY' ||
    field('lblUseCodeDescription2') !== 'SINGLE FAMILY' ||
    !field('grdWebAddress').includes(
      'NO ADDITIONAL ADDRESSES AVAILABLE FOR THIS PARCEL',
    )
  )
    throw invalidSourceRecord;
  const m = /^(\d+)\/\s*\/\s*(\d+)\/\s*\/$/.exec(field('lblMblu'))
  if (!m || !/^\d+$/.test(field('lblAcctNum')))
    throw Error('Ambiguous map, lot, account or unit')
  // Town seal and the Owner of Record block do not supply situs city or ZIP.
  const address = site(street, 'NEW MILFORD', null, null)
  if (address.unit_identifier) throw invalidSourceRecord;
  const refs = [
    ...$('script')
      .text()
      .matchAll(/window\.open\("((?:\/cards\/)[^"]+)"\)/gi),
  ]
  if (
    refs.length !== 1 ||
    refs[0][1] !== '/cards/NewmilfordCTCards//' + id + '.pdf'
  )
    throw invalidSourceRecord;
  function rows(name, headers) {
    const lines = one('MainContent_grd' + name)
      .find('tr')
      .toArray()
      .map((tr) =>
        $(tr)
          .children('th,td')
          .toArray()
          .map((x) => clean($(x).text())),
      )
    if (
      lines.shift()?.join('|') !== headers ||
      !lines.length ||
      lines.some((r) => r.length !== headers.split('|').length)
    )
      throw Error('Changed ' + name + ' table')
    return lines
  }
  return {
    address,
    street,
    account: field('lblAcctNum'),
    map: m[1],
    lot: m[2],
    zone: field('lblZone'),
    pdf: 'https://gis.vgsi.com' + refs[0][1].replace('//', '/'),
    field,
    rows,
  }
}
function dollars(v) {
  if (!/^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)$/.test(v))
    throw Error('Invalid currency')
  return Number(v.slice(1).replace(/,/g, ''))
}
function current({ field, rows }) {
  const values = {}
  for (const kind of ['Asmt', 'Appr']) {
    const header =
      'VALUATION YEAR|BUILDING|EXTRA FEATURES|OUTBUILDINGS|LAND|TOTAL'
    const list = rows('CurrentValue' + kind, header),
      history = rows('HistoryValues' + kind, header)
    if (
      list.length !== 1 ||
      history.length !== 1 ||
      list[0].join('|') !== history[0].join('|')
    )
      throw Error('Unexpected or conflicting valuation history')
    const [year, ...amounts] = list[0]
    const [building, extra, out, land, total] = amounts.map(dollars)
    if (
      !/^20\d\d$/.test(year) ||
      total !== land + building + extra + out ||
      dollars(
        field(kind === 'Asmt' ? 'lblGenAssessment' : 'lblGenAppraisal'),
      ) !== total
    )
      throw invalidSourceRecord;
    values[kind] = { year: +year, building, extra, out, land, total }
  }
  if (values.Asmt.year !== values.Appr.year)
    throw invalidSourceRecord;
  return values
}
// The card is a digitally generated Cairo PDF. Read only its first page
// content stream (not its photos). Stock handler JS has no zlib module.
// Bound the output, require the expected dynamic Huffman block and check
// the stream length and Adler-32 before interpreting the text operators.
function content(bytes) {
  const fail = () => {
    throw Error('Unsupported or damaged assessment PDF')
  }
  const header = bytes.subarray(0, 128).toString()
  const start = header.indexOf('stream\n') + 7
  if (
    !header.startsWith('%PDF-1.4') ||
    !header.includes(
      '3 0 obj\n<< /Length 4 0 R\n   /Filter /FlateDecode\n>>\nstream\n',
    ) ||
    bytes[start] !== 120 ||
    bytes[start + 1] !== 156
  )
    fail()
  let bit = (start + 2) * 8
  function get(n) {
    let value = 0
    if (bit + n > bytes.length * 8) fail()
    for (let i = 0; i < n; i++, bit++)
      value |= ((bytes[bit >> 3] >> (bit & 7)) & 1) << i
    return value
  }
  function tree(lengths) {
    const codes = []
    let next = 0
    for (let n = 1; n <= 15; n++) {
      next *= 2
      const row = (codes[n] = new Map())
      lengths.forEach((len, i) => {
        if (len === n) row.set(next++, i)
      })
      if (next > 2 ** n) fail()
    }
    return () => {
      let code = 0
      for (let n = 1; n <= 15; n++) {
        code = code * 2 + get(1)
        if (codes[n].has(code)) return codes[n].get(code)
      }
      fail()
    }
  }
  if (get(1) !== 1 || get(2) !== 2) fail()
  const nl = 257 + get(5),
    nd = 1 + get(5),
    nc = 4 + get(4),
    sizes = []
  const order = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
  ]
  for (let i = 0; i < nc; i++) sizes[order[i]] = get(3)
  const code = tree(sizes),
    lengths = []
  while (lengths.length < nl + nd) {
    const c = code()
    if (c < 16) lengths.push(c)
    else {
      if (c === 16 && !lengths.length) fail()
      const n = c === 16 ? 3 + get(2) : c === 17 ? 3 + get(3) : 11 + get(7)
      lengths.push(...Array(n).fill(c === 16 ? lengths.at(-1) : 0))
    }
  }
  if (lengths.length !== nl + nd || !lengths[256]) fail()
  const lit = tree(lengths.slice(0, nl)),
    dist = tree(lengths.slice(nl))
  const base = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
    83, 99, 115, 131, 163, 195, 227, 258,
  ]
  const out = []
  for (;;) {
    if (out.length > 131072) fail()
    const x = lit()
    if (x === 256) break
    if (x < 256) {
      out.push(x)
      continue
    }
    if (x > 285) fail()
    const i = x - 257,
      len = base[i] + get(i === 28 ? 0 : Math.max(0, (i >> 2) - 1))
    const d = dist(),
      e = (d >> 1) - 1
    const offset = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << e) + get(e)
    if (d >= 30 || offset > out.length) fail()
    for (let j = 0; j < len; j++) out.push(out[out.length - offset])
  }
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  const end = Math.ceil(bit / 8)
  if (
    bytes[end] !== b >> 8 ||
    bytes[end + 1] !== (b & 255) ||
    bytes[end + 2] !== a >> 8 ||
    bytes[end + 3] !== (a & 255)
  )
    fail()
  const trailer = bytes
    .subarray(end + 4, end + 75)
    .toString()
    .match(/^\nendstream\nendobj\n4 0 obj\s+(\d+)\nendobj/)
  const doc = bytes.toString()
  if (
    !trailer ||
    +trailer[1] !== end + 5 - start ||
    !doc.includes('/Count 2\n') ||
    !doc.includes('/Contents 3 0 R') ||
    !doc.trimEnd().endsWith('%%EOF')
  )
    fail()
  return out.map((c) => String.fromCharCode(c)).join('')
}
function assessments(bytes, id, p, Asmt, Appr) {
  const text = []
  let x, y, scale
  for (const line of content(bytes).split('\n')) {
    const v = line.split(' ').map(Number)
    if (line.endsWith(' Tm')) {
      if (v[0] !== v[3] || v[1] || v[2])
        throw Error('Unexpected card text transform')
      scale = v[0]
      x = v[4]
      y = v[5]
    } else if (line.endsWith(' Td')) {
      x += scale * v[0]
      y += scale * v[1]
    } else if (/T[Jj]$/.test(line)) {
      const value = Array.from(
        line.matchAll(/\(((?:\\.|[^()])*)\)/g),
        (m) => m[1],
      )
        .join('')
        .replace(/\\([()\\])/g, '$1')
      text.push({ x, y, v: clean(value) })
    }
  }
  const box = (l, r, b, t) =>
    text
      .filter((o) => o.x >= l && o.x < r && o.y >= b && o.y < t)
      .sort((a, b) => a.x - b.x)
  function cell(l, r, y) {
    return box(l, r, y - 1, y + 1)
      .map((o) => o.v)
      .join(' ')
      .trim()
  }
  if (
    cell(18, 90, 589) !== 'PROPERTY LOCATION' ||
    cell(90, 280, 589) !== p.street ||
    cell(18, 65, 580) !== 'VISION ID' ||
    cell(65, 160, 580) !== id ||
    cell(200, 280, 580) !== p.account ||
    cell(315, 460, 589).replace(/ /g, '') !== p.map + '//' + p.lot + '//' ||
    cell(685, 780, 533) !== 'NEW MILFORD, CT' ||
    cell(525, 780, 452).replace(/ /g, '') !== 'PREVIOUSASSESSMENTS(HISTORY)'
  )
    throw invalidSourceRecord;
  const money = (v) => dollars('$' + v)
  if (
    money(cell(548, 615, 461)) !== Appr.total ||
    money(cell(616, 684, 461)) !== Asmt.total
  )
    throw Error('Card total differs from webpage')
  const labels = {
    '1-1': 'RES LAND',
    '1-3': 'DWELLING',
    '1-4': 'RES OUTBL',
    '5-1': 'VAC RS LN',
  }
  const components = box(515, 545, 475, 555)
  let appraisal = 0
  const currentCodes = {}
  for (const o of components) {
    if (
      !labels[o.v] ||
      labels[o.v] !== cell(440, 515, o.y) ||
      Object.hasOwn(currentCodes, o.v)
    )
      throw Error('Invalid current classification')
    currentCodes[o.v] = money(cell(616, 684, o.y))
    appraisal += money(cell(545, 616, o.y))
  }
  if (appraisal !== Appr.total) throw Error('Conflicting card appraisal')
  // Printed history is in three columns with separate assessment codes.
  return [
    [441, 553],
    [553, 661],
    [661, 775],
  ].map(([l, r], i) => {
    const year = cell(l, l + 29, 431)
    if (
      cell(l, l + 29, 443) !== 'YEAR' ||
      year !== String(Asmt.year - i) ||
      cell(l + 29, l + 60, 389) !== 'TOTAL'
    )
      throw invalidSourceRecord;
    const total = money(cell(l + 60, r, 389)),
      values = {}
    const codes = box(l + 29, l + 60, 395, 436),
      amounts = box(l + 60, r, 395, 436)
    if (codes.length !== amounts.length)
      throw Error('Missing assessment amounts')
    for (const o of codes) {
      if (!/^(?:1-[134]|5-1)$/.test(o.v) || Object.hasOwn(values, o.v))
        throw Error('Unknown or duplicate assessment category')
      values[o.v] = money(cell(l + 60, r, o.y))
    }
    if (
      !i &&
      (codes.length !== components.length ||
        codes.some((o) => currentCodes[o.v] !== values[o.v]))
    )
      throw Error('Conflicting current codes')
    // 5-1 is vacant residential land. 1-3 includes extra features.
    // Building/improvement value also includes 1-4 outbuildings.
    const land = values['1-1'] + (values['5-1'] || 0),
      building = values['1-3'] + (values['1-4'] || 0)
    if (
      !(land > 0 && building > 0) ||
      Object.values(values).reduce((a, b) => a + b, 0) !== total ||
      (!i &&
        (total !== Asmt.total ||
          land !== Asmt.land ||
          values['1-3'] !== Asmt.building + Asmt.extra ||
          (values['1-4'] || 0) !== Asmt.out))
    )
      throw Error('Inconsistent assessment components')
    const row = {
      tax_year: +year,
      property_assessed_value_amount: total,
      property_land_amount: land,
      property_building_amount: building,
    }
    if (!i) row.property_market_value_amount = Appr.total
    return row
  })
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  async function source(c) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[c.name],
    )
    return key
  }
  async function emit(type, obj, relation = type, key = type, src = primary) {
    await writeJson(key, obj)
    await link(type + '_has_source_http_request', key, src)
    if (relation) await link('property_has_' + relation, 'property', key)
    return key
  }

  const caps = input.captures.captures,
    c = caps[0],
    req = c?.request,
    q = req?.multiValueQueryString,
    id = q?.pid?.[0]
  if (
    !valid(id) ||
    caps.length !== 2 ||
    c?.name !== 'parcel' ||
    c.type !== 'html' ||
    c.path !== 'captures/parcel.html' ||
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== 1 ||
    !Array.isArray(q.pid) ||
    q.pid.length !== 1 ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  if (input.captures.sourceUrl !== url + '?pid=' + id)
    throw invalidSourceRecord;
  const p = parcel(load(await readCapture('parcel')), id)
  const primary = await source(c)
  const property = {
    property_type: 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: null,
    property_usage_type: 'Residential',
    number_of_units: 1,
  }
  if (p.zone && !missing.test(p.zone)) property.zoning = p.zone
  await emit('property', property, null)
  await emit('normalized_address', p.address, 'address')
  await emit('location', {
    lot: p.lot,
    section: null,
    block: null,
    township: null,
    range: null,
  })
  await emit('file', {
    name: 'New Milford PID ' + id + '.html',
    original_url: url + '?pid=' + id,
  })
  const { Asmt, Appr } = current(p)
  const card = caps[1],
    request = card.request
  if (
    card.name !== 'card' ||
    card.type !== 'pdf' ||
    card.path !== 'captures/card.pdf' ||
    request.url !== p.pdf ||
    request.method !== 'GET' ||
    Object.keys(request).length !== 2
  )
    throw invalidSourceRecord;
  const src = await source(card)
  await emit(
    'file',
    { name: 'New Milford PID ' + id + '.pdf', original_url: p.pdf },
    'file',
    'file_card',
    src,
  )
  const history = assessments(readCaptureBytes('card'), id, p, Asmt, Appr)
  for (const row of history) {
    const key = await emit(
      'tax',
      {
        ...row,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      'tax',
      'tax_' + row.tax_year,
      src,
    )
    await link('tax_has_file', key, 'file_card')
    if (row.tax_year === Asmt.year) {
      await link('tax_has_file', key, 'file')
      await link('tax_has_source_http_request', key, primary)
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
