const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{8}[A-Z0-9]{0,4}$/
const missing =
  /\b(?:UNK|UNKNOWN|UNASSIGNED|UNNAMED|VACANT|TBD|NONE|NULL|NA|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE)\b/
const suffixes =
  'Rd St Ave Blvd Cir Dr Pkwy Ln Way Pl Ter Ct Pt Trl Loop Trce Run Path Aly Cv Xing Sq Ext Hts Rdg Bnd Row Grv Mnr Crk Gln Walk Pike Park Hwy'.split(
    ' ',
  )
function street(raw, city = null, zip = null) {
  const line = clean(raw).replace(/\./g, '')
  const match =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    !match ||
    missing.test(line) ||
    (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || missing.test(city))) ||
    (zip !== null && !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or invalid physical address')
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && suffixes.find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|AND|OR|PO BOX)\b/.test(name) ||
    (!suffix && !/^(?:(?:US|NC) )?HWY \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b\d+\b/.test(name) && !/^((?:US|NC) )?HWY \d+[A-Z]?$/.test(name))
  )
    throw Error('Ambiguous physical street')
  return {
    country_code: 'US',
    county_name: 'Union',
    state_code: 'NC',
    street_number: match[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.split('-')[1] ?? null,
  }
}

const base = 'https://ucinspect.unioncountync.gov/EvolvePublic/'
function permitCSV(raw, id) {
  // Evolve's "Export to Excel" is a headerless CSV. Require one complete row.
  const cells = []
  let text = String(raw)
    .replace(/^\uFEFF/, '')
    .trimEnd()
  while (text) {
    const m = /^(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|$)/.exec(text)
    if (!m || !m[0]) throw Error('Invalid or multiple CSV records')
    cells.push((m[1] ?? m[2]).replace(/""/g, '"').trim())
    text = text.slice(m[0].length)
  }
  const [location, code, record, contractor, action] = cells
  const status = /^(\d{9}) \((.+?) (\d{1,2})\/(\d{1,2})\/(\d{4})\)$/.exec(record)
  if (
    cells.length !== 5 ||
    action !== 'Permit Details' ||
    !status ||
    status[1] !== id ||
    !/^\d+ - .+/.test(code)
  )
    throw Error('Permit export identity conflict')
  const [, number, state, m, d, y] = status
  const date = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
  if (date <= '1900-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
    throw Error('Invalid permit status date')
  const parts = clean(location).split(/,\s*/)
  if (parts.length !== 2) throw Error('Missing or ambiguous permit street and city')
  return { number, state, date, code, contractor: clean(contractor), address: street(...parts) }
}

async function search(tools, type, first, last) {
  async function read(response) {
    if (response.status !== 200) throw Error('Evolve HTTP ' + response.status)
    return tools.cheerio.load(response.text())
  }
  let $ = await read(await tools.http.get(base))
  async function post(target, arg = '', extra = {}) {
    const fields = {}
    $('form input[type=hidden][name]').each((_, el) => {
      const k = $(el).attr('name')
      if (k.startsWith('__')) fields[k] = $(el).attr('value') || ''
    })
    if (!fields.__VIEWSTATE || !fields.__EVENTVALIDATION) throw Error('Missing public search form')
    Object.assign(fields, { __EVENTTARGET: target, __EVENTARGUMENT: arg }, extra)
    const body = Object.entries(fields)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&')
    $ = await read(
      await tools.http.request({
        method: 'POST',
        url: base,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      }),
    )
  }
  await post('BL_Menu1', '1')
  if (clean($('#LB_Title').text()) !== 'PERMIT SEARCH') throw Error('Permit search unavailable')
  await post('DL_SearchType', '', { DL_SearchType: type, TB_SearchText1: '' })
  const fields = { DL_SearchType: type, TB_SearchText1: first }
  if (last) fields.TB_SearchText2 = last
  await post('BT_Search', '', fields)
  if (
    $('#TB_SearchText1').attr('value') !== first ||
    (last && $('#TB_SearchText2').attr('value') !== last)
  )
    throw Error('Unexpected search criteria')
  const count = /^(\d+) permits? listed\.$/.exec($('#LB_SearchItems').text().trim())
  const rows = $('#ItemsList .Results')
    .toArray()
    .map((el) => {
      const label = $(el).find('.Results3 span').text().trim()
      const number = /^(\d{9}) \(.+\)$/.exec(label)?.[1]
      if (!number) throw Error('Missing permit number in list')
      return { permit_number: number }
    })
  if (
    !count ||
    rows.length !== +count[1] ||
    new Set(rows.map((r) => r.permit_number)).size !== rows.length
  )
    throw Error('Incomplete or ambiguous permit results')
  if (last) return rows
  if (rows.length !== 1 || rows[0].permit_number !== first) throw Error('No unique matching permit')
  // The page contains session state. Save only the county's complete, single-record CSV download.
  await post('LBT_ExportSearchItems', '', fields)
  const paths = $('script')
    .toArray()
    .flatMap((el) =>
      Array.from(
        $(el)
          .text()
          .matchAll(/window\.open\("(tempview\/exportresults_\d+\.csv)"/g),
        (m) => m[1],
      ),
    )
  if (paths.length !== 1 || paths[0].includes($('#LB_Information').attr('sessionid') || 'missing'))
    throw Error('Missing independent CSV export')
  const response = await tools.http.get(base + paths[0])
  if (response.status !== 200) throw Error('Permit export HTTP ' + response.status)
  permitCSV(response.text(), first)
  await tools.capture.save('permit-' + first, response)
}
export async function list({ from, to, params, tools, ...rest }) {
  const valid = (s) =>
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    new Date(s).toISOString().slice(0, 10) === s
  if (
    Object.keys(rest).length ||
    Object.keys(params ?? {}).length ||
    !valid(from) ||
    !valid(to) ||
    from > to
  )
    throw Error('Expected only valid issue dates')
  const fmt = (d) => d.slice(5, 7) + '/' + d.slice(8) + '/' + d.slice(0, 4)
  // Evolve compares against midnight. Equal endpoints miss daytime issues.
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  return search(tools, 'Date Range', fmt(from), fmt(end))
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'permit_number' ||
    typeof input.permit_number !== 'string' ||
    !/^\d{9}$/.test(input.permit_number) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected a permit list row')
  await search(tools, 'Permit Number', input.permit_number)
}
