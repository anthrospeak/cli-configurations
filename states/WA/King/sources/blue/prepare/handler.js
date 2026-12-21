const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(street, zip, city) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street).toUpperCase(),
    )
  const z = /^(98\d{3})(?:-(\d{4}))?$/.exec(zip)
  if (
    !m ||
    !z ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /^[-0]+$/.test(m[6]) ||
    /\b(UNKNOWN|NO ADDRESS|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|UNNAMED|UNDETERMINED|REDACTED|WITHHELD|UNNUMBERED|NO NAME|INVALID|NOT AVAILABLE|TBD|PENDING|NONE|NULL|N A|NA|UNK|XXX+|VACANT|APT|STE|SUITE|UNIT|PO BOX|P O BOX)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(m[3])
  )
    throw Error('Missing, ambiguous or unsupported King County situs')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    state_code: 'WA',
    county_name: 'King',
    country_code: 'US',
    postal_code: z[1],
    plus_four_postal_code: z[2] || null,
    route_number: null,
  }
}
const base = 'https://blue.kingcounty.com/Assessor/eRealProperty/'
function one($, id) {
  const item = $('[id="cphContent_' + id + '"]')
  if (item.length !== 1) throw Error('Missing or repeated ' + id)
  return item
}
function fields($, name) {
  const out = Object.create(null)
  one($, 'DetailsView' + name)
    .find('tr')
    .each((_, tr) => {
      const cells = $(tr).children('td')
      const label = clean(cells.first().text())
      if (cells.length !== 2 || !label || label in out)
        throw Error('Unexpected or duplicate ' + name + ' field ' + label)
      out[label] = clean(cells.last().text())
    })
  return out
}
function checkPage($, page, id) {
  const dashboard = page === 'Dashboard'
  if (
    !/^\d{10}$/.test(id) ||
    /^0+$/.test(id) ||
    $('form#frmMain').length !== 1 ||
    $('form#frmMain').attr('action') !== './' + page + '.aspx?ParcelNbr=' + id
  )
    throw Error('Wrong assessor request')
  const header = fields($, dashboard ? 'DashboardHeader' : 'Parcel')
  const parcel = header[dashboard ? 'Parcel Number' : 'Parcel']
  if (
    parcel !== id.slice(0, 6) + '-' + id.slice(6) ||
    (!dashboard && one($, 'HiddenFieldParcel').attr('value') !== id)
  )
    throw Error('Parcel mismatch')
  const raw = header['Site Address']
  const parts = /^(.+) (98\d{3}(?:-\d{4})?)$/.exec(raw)
  if (!parts) throw Error('Missing or ambiguous property site')
  // Jurisdiction is a taxing jurisdiction. No situs city appears in this report.
  const situs = address(parts[1], parts[2], null)
  return { raw, situs, parcel_identifier: parcel.replace('-', '') }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:033-)?(?!0{10}$)\d{10}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Supply only King County parcel_id as text')
  const id = input.parcel_id.replace(/^033-/, '')
  let site
  for (const page of ['Detail', 'Dashboard']) {
    const res = await tools.http.request({
      method: 'GET',
      url: base + page + '.aspx',
      multiValueQueryString: { ParcelNbr: [id] },
    })
    if (res.status !== 200) throw Error('Assessor HTTP ' + res.status)
    const body = res.text()
    if (
      /__RequestVerificationToken|access_token|sessionid|auth_token|api_key|set-cookie/i.test(
        body,
      )
    )
      throw Error('Unexpected authentication material')
    const { raw } = checkPage(tools.cheerio.load(body), page, id)
    if (site && site !== raw) throw Error('Conflicting assessor addresses')
    site = raw
    await tools.capture.save(page.toLowerCase(), res)
  }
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
