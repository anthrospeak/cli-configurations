const statewide =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const county =
  'https://gis.brevardfl.gov/gissrv/rest/services/Base_Map/Parcel_New_WKID2881/MapServer/5/query'
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcelId(value) {
  if (typeof value !== 'string' || !/^\d{2}[ A-Z]?\d{4}-[A-Z0-9]+(?:-[A-Z0-9.*]+)+$/i.test(value.trim()))
    throw Error('Expected Brevard parcel ID as text')
  return value.trim().toUpperCase()
}
const stateQuery = (id) => "CO_NO=15 AND PARCEL_ID='" + id + "'"
function single(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel result')
  return data.features[0].attributes
}
function account(row, id) {
  if (row.CO_NO !== 15 || row.PARCEL_ID !== id || !/^\d{7}$/.test(row.ALT_KEY))
    throw Error('State parcel mismatch')
  return row.ALT_KEY
}
function check(row, card, id) {
  const key = account(row, id)
  if (String(card.TaxAcct) !== key || String(card.PROPERTY_ID) !== key || text(card.PARCEL_ID) !== id)
    throw Error('Appraiser account or parcel mismatch')
  // The county GIS street fields omit post-directions. Retain those from the state roll.
  const street = [card.STREET_NUMBER, card.STREET_DIRECTION_PREFIX, card.STREET_NAME, card.STREET_TYPE]
    .map(text)
    .filter(Boolean)
    .join(' ')
  const suffix = text(row.PHY_ADDR1).slice(street.length)
  if (
    !/^\d+[A-Z]?$/.test(text(card.STREET_NUMBER)) ||
    !text(card.STREET_NAME) ||
    text(row.PHY_ADDR1) !== street + suffix ||
    !/^([ ](?:N|S|E|W|NE|NW|SE|SW))?$/.test(suffix) ||
    !text(card.CITY) ||
    text(card.CITY) !== text(row.PHY_CITY) ||
    text(card.ZIP_CODE) !== text(row.PHY_ZIPCD) ||
    !/^\d{5}$/.test(text(card.ZIP_CODE)) ||
    text(row.PHY_ADDR2) ||
    text(card.CONDO_NUMBER) ||
    Number(card.CONDONUMBER) > 0
  )
    throw Error('Conflicting or ambiguous situs or unit')
  return suffix.trim() || null
}
const clerk = 'https://vaclmweb1.brevardclerk.us/TributeWeb/'
function cases($, key) {
  const rows = []
  if ($('a[href*="Page$"]').length || $('tr[caseid]').length >= 100)
    throw Error('Incomplete Clerk results')
  $('tr[caseid]').each((_, el) => {
    const cells = $(el)
      .find('td')
      .toArray()
      .map((td) => text($(td).text()))
    const id = $(el).attr('caseid')
    if (!/^\d+$/.test(id) || cells[4] !== key || !/^\d+$/.test(cells[1]))
      throw Error('Unmatched Clerk search row')
    rows.push({
      id,
      file: cells[1],
      certificate: cells[2],
      date: cells[5],
      status: cells[6],
      price: cells[8],
    })
  })
  const count = text($('#lblReturnedRecords').text()).match(/^(\d+) Records Returned$/)
  if (!count || Number(count[1]) !== rows.length || new Set(rows.map((r) => r.id)).size !== rows.length)
    throw Error('Missing, truncated or duplicate Clerk results')
  return rows
}
function attachment($, entry, row, label) {
  const field = (name) =>
    text(
      $('td.detailfield')
        .filter((_, el) => text($(el).text()) === name)
        .next()
        .text(),
    )
  if (
    field('File Number') !== entry.file ||
    field('Certificate') !== entry.certificate ||
    field('Tax Account Number') !== row.ALT_KEY
  )
    throw Error('Clerk case mismatch')
  const links = $('td')
    .filter((_, el) => text($(el).text()) === label)
    .closest('tr')
    .find('a[document]')
  if (!links.length) return null
  const geo = field('Legal Description').split('GEO NUMBER').pop().trim().replace(/-\s+-/g, '-*-')
  if (geo !== row.PARCEL_ID || links.length !== 1) throw Error('Ambiguous case parcel or attachment')
  const doc = links.attr('document')
  if (!/^\d+$/.test(doc) || links.attr('href') !== 'ShowPDF.aspx?D=' + doc + '&B=1')
    throw Error('Unexpected document link')
  return doc
}
async function get(tools, url, query) {
  const res = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: Object.fromEntries(Object.entries(query).map(([k, v]) => [k, [v]])),
  })
  if (res.status !== 200) throw Error('Brevard HTTP ' + res.status)
  return res
}
export async function fetch({ input, tools }) {
  const id = parcelId(input.parcel_id ?? input.parcel?.parcel_identifier ?? input.request_identifier)
  if (input.parcel?.parcel_identifier != null && parcelId(input.parcel.parcel_identifier) !== id)
    throw Error('Conflicting parcel identifiers')
  const query = { returnGeometry: 'false', outFields: '*', f: 'json' }
  const state = await get(tools, statewide, { ...query, where: stateQuery(id) })
  const row = single(state.json())
  const key = account(row, id)
  if (input.account_id != null && input.account_id !== key) throw Error('Conflicting tax account')
  if (input.situs != null && text(input.situs).toUpperCase() !== text(row.PHY_ADDR1))
    throw Error('Conflicting situs street')
  const local = await get(tools, county, { ...query, where: 'TaxAcct=' + key })
  check(row, single(local.json()), id)
  await tools.capture.save('roll', state)
  await tools.capture.save('card', local)
  // Public archive, exact account search. No login or click-through.
  const url = clerk + 'SearchCases.aspx'
  const form = tools.cheerio.load((await tools.http.get(url)).text())
  const fields = {}
  form('input[type=hidden][name]').each((_, el) => {
    fields[form(el).attr('name')] = form(el).attr('value') || ''
  })
  if (!fields.__VIEWSTATE || !fields.__EVENTVALIDATION) throw Error('Missing public search form')
  Object.assign(fields, {
    hidSearchType: '2',
    txtValue: key,
    ddBeginEndWildcard: '3',
    ddStatus: '0',
    txtPageSize: '100',
    butSearch: 'Search Records',
  })
  const index = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(fields)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (index.status !== 200) throw Error('Clerk search HTTP ' + index.status)
  const entries = cases(tools.cheerio.load(index.text()), key)
  await tools.capture.save('index', index)
  for (const item of entries) {
    if (item.status !== 'SOLD') continue
    const detail = await get(tools, clerk + 'casedetail.aspx', { CID: item.id })
    const doc = attachment(tools.cheerio.load(detail.text()), item, row, 'TAX DEED')
    if (!doc) throw Error('Missing tax deed')
    const pdf = await get(tools, clerk + 'ShowPDF.aspx', { D: doc, B: '1' })
    if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Expected public Clerk PDF')
    await tools.capture.save('case' + item.id, detail)
    await tools.capture.save('pdf' + item.id, pdf)
  }
}
