const url = 'https://taxweb.iredellcountync.gov/PublicAccess/RealEstate.aspx'
const prefix = 'ctl00$contentplaceholderRealEstateSearch$usercontrolRealEstateSearch$'
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const parcel = /^(?!0{10})\d{10}\.\d{3}$/

function check(search, detail, id) {
  const grid = search('table[id$="_gridviewSearchResults"]')
  const rows = grid.find('tr')
  const cells = rows.eq(1).find('td')
  const label = (k) => clean(detail('#tableSelectedParcel [id$="_' + k + '"]').text())
  if (
    grid.length !== 1 ||
    rows.length !== 2 ||
    cells.length !== 8 ||
    clean(rows.eq(0).find('th').eq(2).text()) !== 'Property Address' ||
    clean(cells.eq(0).text()) !== id ||
    label('LabelParcelNumber') !== id ||
    !label('labelAccountNumber') ||
    clean(cells.eq(3).text()) !== label('labelAccountNumber') ||
    clean(cells.eq(7).text()) !== label('labelLegalDescription') ||
    detail('form#aspnetForm').attr('action') !== './RealEstate.aspx?ParcelNumber=' + id
  )
    throw Error('Missing, ambiguous or conflicting Iredell parcel')
  const site = clean(cells.eq(2).text()).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(site) ||
    /\b(?:UNKNOWN|NONE|NULL|UNNAMED|TBD|VACANT|UNASSIGNED|NO ADDRESS|UNAVAILABLE|NOT ASSIGNED)\b/.test(
      site,
    )
  )
    throw Error('Missing property address')
  const buildings = detail('table[id$="_gridviewParcelBuilding"] tr').has('td')
  if (String(buildings.length) !== clean(cells.eq(1).text())) throw Error('Conflicting building counts')
  buildings.each((_, el) => {
    const row = detail(el).find('td')
    if (row.length !== 16 || clean(row.eq(8).text()).toUpperCase() !== site)
      throw Error('Conflicting building location')
  })
  return site
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !input ||
    typeof id !== 'string' ||
    !parcel.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id as an Iredell PIN')
  const page = async (spec) => {
    const r = await tools.http.request({ url, ...spec })
    if (r.status !== 200) throw Error('Iredell Real Estate HTTP ' + r.status)
    return [r, tools.cheerio.load(r.text())]
  }
  const [, form] = await page({ method: 'GET' })
  // Public Web Forms control state. The search grid carries the parcel situs even on vacant lots.
  const fields = {
    __VIEWSTATE: form('#__VIEWSTATE').val(),
    __VIEWSTATEGENERATOR: form('#__VIEWSTATEGENERATOR').val(),
  }
  if (!fields.__VIEWSTATE || !fields.__VIEWSTATEGENERATOR) throw Error('Missing search controls')
  for (const [k, v] of Object.entries({
    MAP: id.slice(0, 4),
    BLK: id.slice(4, 6),
    PIN: id.slice(6, 10),
    CONDO: id.slice(11),
  }))
    fields[prefix + 'ctrlParcelNumber$txt' + k] = v
  fields[prefix + 'buttonSearch'] = 'Search'
  const body = Object.entries(fields)
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
    .join('&')
  const [results, search] = await page({ method: 'POST', body })
  if (clean(search('table[id$="_gridviewSearchResults"] tr td:first-child a').text()) !== id)
    throw Error('No unique parcel result')
  const [record, detail] = await page({ method: 'GET', multiValueQueryString: { ParcelNumber: [id] } })
  check(search, detail, id)
  await tools.capture.save('search', results)
  await tools.capture.save('record', record)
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
