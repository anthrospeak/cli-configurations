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
    throw Error('Ambiguous street')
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
    throw Error('Unverified New Milford parcel, property type or address')
  const m = /^(\d+)\/\s*\/\s*(\d+)\/\s*\/$/.exec(field('lblMblu'))
  if (!m || !/^\d+$/.test(field('lblAcctNum')))
    throw Error('Ambiguous map, lot, account or unit')
  // Town seal and the Owner of Record block do not supply situs city or ZIP.
  const address = site(street, 'NEW MILFORD', null, null)
  if (address.unit_identifier) throw Error('Unverified unit')
  const refs = [
    ...$('script')
      .text()
      .matchAll(/window\.open\("((?:\/cards\/)[^"]+)"\)/gi),
  ]
  if (
    refs.length !== 1 ||
    refs[0][1] !== '/cards/NewmilfordCTCards//' + id + '.pdf'
  )
    throw Error('Wrong parcel card reference')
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
      throw Error('Inconsistent valuation or components')
    values[kind] = { year: +year, building, extra, out, land, total }
  }
  if (values.Asmt.year !== values.Appr.year)
    throw Error('Appraisal year mismatch')
  return values
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !valid(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Only New Milford parcel_id (PID) accepted')
  const id = input.parcel_id
  const reply = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: { pid: [id] },
  })
  if (reply.status !== 200) throw Error('Assessor HTTP ' + reply.status)
  const p = parcel(tools.cheerio.load(reply.text()), id)
  current(p)
  await tools.capture.save('parcel', reply)
  await new Promise((resolve) => setTimeout(resolve, 1800))
  const card = await tools.http.get(p.pdf)
  if (card.status !== 200 || card.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Expected assessment card, HTTP ' + card.status)
  await tools.capture.save('card', card)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
