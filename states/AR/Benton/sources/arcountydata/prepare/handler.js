const root = 'https://www.arcountydata.com/'
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const idPattern = /^\d{2}-\d{5}-\d{3}$/
const body = (id) => 'ParcelNumber=' + id + '&searchCounties=Benton&search=Search'
function findResult($, id) {
  const a = $('a[href*="parcel_sponsor.asp?"]')
  const key = /^parcel_sponsor\.asp\?item=([A-F0-9]+)&Page=1&countycode=BENTAX$/.exec(
    a.attr('href') ?? '',
  )
  if (
    a.length !== 1 ||
    tidy(a.text()) !== id ||
    !key ||
    !/Parcels Returned:\s*1\b/.test(tidy($('body').text()))
  )
    throw Error('Missing or ambiguous Benton parcel')
  const cells = a.closest('tr').children('td')
  const site =
    cells
      .eq(3)
      .html()
      ?.split(/<br\s*\/?>/i)
      .map(tidy)
      .filter(Boolean) ?? []
  if (
    site[0] !== 'Benton County' ||
    site.length < 2 ||
    site.length > 3 ||
    !/^[1-9]\d*[A-Z]?\s/i.test(site[1])
  )
    throw Error('Missing or ambiguous Benton site')
  return { item: key[1], street: site[1], city: site[2] || '', kind: tidy(cells.eq(2).text()) }
}
function checkDetail($, id, hit) {
  function value(label) {
    const cell = $('td')
      .filter((i, t) => tidy($(t).text()) === label)
      .next('td')
    if (cell.length !== 1) throw Error('Expected one ' + label)
    return cell
  }
  if (
    tidy(value('Parcel Number:').text()) !== id ||
    tidy(value('County Name:').text()) !== 'Benton County'
  )
    throw Error('Parcel identity conflict')
  const site = value('Property Address:').clone()
  site.find('a').remove()
  const parts = site
    .html()
    .split(/<br\s*\/?>/i)
    .map(tidy)
    .filter(Boolean)
  // Rural records can end immediately after the numbered street.
  if (!hit.city && parts.length <= 2 && parts.at(-1) === hit.street)
    return { street: hit.street, city: '' }
  const region = parts.pop()?.match(/^(.*?),?\s*\bAR(?:\s+(\d{5})(?:-(\d{4}))?)?$/)
  const street = parts.pop()
  if (
    !region ||
    parts.length > 1 ||
    street !== hit.street ||
    tidy(region[1]) !== hit.city ||
    /\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|NO ADDRESS|VACANT|UNNAMED|UNAVAILABLE)\b/i.test(street)
  )
    throw Error('Missing or conflicting situs')
  return { street, city: hit.city, zip: region[2], plus: region[3] }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {}).length !== 1 ||
    typeof id !== 'string' ||
    !idPattern.test(id)
  )
    throw Error('Expected only parcel_id')
  async function get(path, args = {}) {
    const r = await tools.http.request({ url: root + path, method: 'GET', ...args })
    if (r.status !== 200) throw Error('Assessor HTTP ' + r.status)
    if (
      /recaptcha|captcha-container|just a moment|session has expired|\bkey\b|token|secret|passw|sessionid|api[_-]?key|bearer|authorization/i.test(
        r.text(),
      )
    )
      throw Error('Cannot use challenge, session or credential-bearing response')
    return r
  }
  // The free sponsored search needs a county selection in the transient HTTP jar.
  await get('county.asp', { multiValueQueryString: { county: ['Benton'] } })
  await get('sponsored.asp')
  const search = await get('results_sponsor.asp', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body(id),
  })
  const hit = findResult(tools.cheerio.load(search.text()), id)
  const card = await get('parcel_sponsor.asp', {
    multiValueQueryString: { item: [hit.item], Page: ['1'], countycode: ['BENTAX'] },
  })
  checkDetail(tools.cheerio.load(card.text()), id, hit)
  await tools.capture.save('search', search)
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
