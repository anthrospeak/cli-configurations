// Report sections from www.arcountydata.com for a single parcel.
const reports = {
  t: (() => {
const root = 'https://www.arcountydata.com/'
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const idPattern = /^\d{2}[A-Z0-9]-\d{3}\.\d{2}-\d{3}\.\d{2}$/
const body = (id) => 'ParcelNumber=' + id + '&searchCounties=&ParcelNumberModifier=begins&search1=Search'
function findResult($, id) {
  const a = $('a[href*="parcel.asp?"]')
  const key = /^parcel\.asp\?item=([A-F0-9]+)&Page=1&countycode=PULTAX$/.exec(a.attr('href') ?? '')
  if (
    a.length !== 1 ||
    tidy(a.text()) !== id.replace(/[.-]/g, '') ||
    !key ||
    !/Parcels Returned:\s*1\b/.test(tidy($('body').text()))
  )
    throw Error('Missing or ambiguous Pulaski parcel')
  const cells = a.closest('tr').children('td')
  const site =
    cells
      .eq(3)
      .html()
      ?.split(/<br\s*\/?>/i)
      .map(tidy)
      .filter(Boolean) ?? []
  if (
    site[0] !== 'Pulaski County' ||
    site.length < 2 ||
    site.length > 3 ||
    !/^[1-9]\d*[A-Z]?\s/i.test(site[1])
  )
    throw Error('Missing or ambiguous Pulaski site')
  return { item: key[1], street: site[1], city: site[2] || '', kind: tidy(cells.eq(2).text()) }
}

function tableRows($, header) {
  const cells = (tr) =>
    $(tr)
      .children('th,td')
      .toArray()
      .map((td) => tidy($(td).text()))
  const found = $('tr')
    .toArray()
    .filter((tr) => cells(tr).join('|') === header)
  if (found.length !== 1) throw Error('Expected one ' + header + ' table')
  return $(found[0]).nextAll('tr').toArray().map(cells)
}

function reports($) {
  const a = $('a').filter((i, a) => tidy($(a).text()) === 'view prior year information')
  const key = /\/reports\/valuation\.asp\?parcelkey=(\d+)&CountyCode=PULTAX'/.exec(
    a.attr('onclick') || '',
  )
  if (a.length !== 1 || !key) throw Error('Missing or ambiguous valuation report')
  return [
    {
      name: 'valuation',
      path: 'reports/valuation.asp',
      q: { parcelkey: [key[1]], CountyCode: ['PULTAX'] },
    },
  ]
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
    tidy(value('Parcel Number:').text()).replace(/[.-]/g, '') !== id.replace(/[.-]/g, '') ||
    tidy(value('County Name:').text()) !== 'Pulaski County'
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
      path !== 'search.asp' &&
      /recaptcha|captcha-container|just a moment|session has expired|\bkey\b|token|secret|passw|sessionid|api[_-]?key|bearer|authorization/i.test(
        r.text(),
      )
    )
      throw Error('Cannot use challenge, session or credential-bearing response')
    return r
  }
  // The free sponsored search needs a county selection in the transient HTTP jar.
  await get('search.asp', { multiValueQueryString: { county: ['Pulaski'] } })
  const search = await get('results.asp', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body(id),
  })
  const hit = findResult(tools.cheerio.load(search.text()), id)
  const card = await get('parcel.asp', {
    multiValueQueryString: { item: [hit.item], Page: ['1'], countycode: ['PULTAX'] },
  })
  checkDetail(tools.cheerio.load(card.text()), id, hit)
  for (const { name, path, q } of reports(tools.cheerio.load(card.text()))) {
    const page = await get(path, { multiValueQueryString: q })
    await tools.capture.save(name, page)
  }
  await tools.capture.save('search', search)
  await tools.capture.save('card', card)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  s: (() => {
const root = 'https://www.arcountydata.com/'
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const idPattern = /^\d{2}[A-Z0-9]-\d{3}\.\d{2}-\d{3}\.\d{2}$/
const body = (id) => 'ParcelNumber=' + id + '&searchCounties=&ParcelNumberModifier=begins&search1=Search'
function findResult($, id) {
  const a = $('a[href*="parcel.asp?"]')
  const key = /^parcel\.asp\?item=([A-F0-9]+)&Page=1&countycode=PULTAX$/.exec(a.attr('href') ?? '')
  if (
    a.length !== 1 ||
    tidy(a.text()) !== id.replace(/[.-]/g, '') ||
    !key ||
    !/Parcels Returned:\s*1\b/.test(tidy($('body').text()))
  )
    throw Error('Missing or ambiguous Pulaski parcel')
  const cells = a.closest('tr').children('td')
  const site =
    cells
      .eq(3)
      .html()
      ?.split(/<br\s*\/?>/i)
      .map(tidy)
      .filter(Boolean) ?? []
  if (
    site[0] !== 'Pulaski County' ||
    site.length < 2 ||
    site.length > 3 ||
    !/^[1-9]\d*[A-Z]?\s/i.test(site[1])
  )
    throw Error('Missing or ambiguous Pulaski site')
  return { item: key[1], street: site[1], city: site[2] || '', kind: tidy(cells.eq(2).text()) }
}

function tableRows($, header) {
  const cells = (tr) =>
    $(tr)
      .children('th,td')
      .toArray()
      .map((td) => tidy($(td).text()))
  const found = $('tr')
    .toArray()
    .filter((tr) => cells(tr).join('|') === header)
  if (found.length !== 1) throw Error('Expected one ' + header + ' table')
  return $(found[0]).nextAll('tr').toArray().map(cells)
}

const salesHeader = 'Filed|Sold|Price|Grantor|Grantee|Book|Page|Deed Type'
function reports($) {
  const links = new Set(
    $('[onclick]')
      .toArray()
      .map(
        (n) =>
          $(n)
            .attr('onclick')
            .match(/'(\/reports\/deedinfo\.asp\?[^']+)'/)?.[1],
      ),
  )
  const paths = new Map()
  for (const row of tableRows($, salesHeader)) {
    const [, , price, , , book, page] = row
    if (!(+price?.replace(/,/g, '') > 0) || !/^\d+$/.test(book) || !/^\d+$/.test(page)) continue
    if (!links.has('/reports/deedinfo.asp?book=' + book + '&page=' + page + '&CountyCode=PULTAX'))
      throw Error('Missing linked deed')
    const name = 'deed-' + book + '-' + page
    paths.set(name, {
      name,
      path: 'reports/deedinfo.asp',
      q: { book: [book], page: [page], CountyCode: ['PULTAX'] },
    })
  }
  return [...paths.values()]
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
    tidy(value('Parcel Number:').text()).replace(/[.-]/g, '') !== id.replace(/[.-]/g, '') ||
    tidy(value('County Name:').text()) !== 'Pulaski County'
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
      path !== 'search.asp' &&
      /recaptcha|captcha-container|just a moment|session has expired|\bkey\b|token|secret|passw|sessionid|api[_-]?key|bearer|authorization/i.test(
        r.text(),
      )
    )
      throw Error('Cannot use challenge, session or credential-bearing response')
    return r
  }
  // The free sponsored search needs a county selection in the transient HTTP jar.
  await get('search.asp', { multiValueQueryString: { county: ['Pulaski'] } })
  const search = await get('results.asp', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body(id),
  })
  const hit = findResult(tools.cheerio.load(search.text()), id)
  const card = await get('parcel.asp', {
    multiValueQueryString: { item: [hit.item], Page: ['1'], countycode: ['PULTAX'] },
  })
  checkDetail(tools.cheerio.load(card.text()), id, hit)
  for (const { name, path, q } of reports(tools.cheerio.load(card.text()))) {
    const page = await get(path, { multiValueQueryString: q })
    await tools.capture.save(name, page)
  }
  await tools.capture.save('search', search)
  await tools.capture.save('card', card)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })()
}

// A single portal lookup per selector. Identical read requests share a response
// only within this fetch. Include the full query, headers and body in the key.
export async function fetch(context) {
  const cache = new Map()
  const evidence = []
  const http = {}
  for (const method of ['get', 'request']) {
    http[method] = async (...args) => {
      const key = JSON.stringify([method, args])
      if (!cache.has(key)) cache.set(key, context.tools.http[method](...args))
      return cache.get(key)
    }
  }
  for (const [section, read] of Object.entries(reports)) {
    const names = new Set()
    const capture = {
      async save(name, response) {
        if (names.has(name)) throw Error('DUPLICATE_CAPTURE')
        names.add(name)
        const existing = evidence.find(e => e.response === response && e.name === name)
        if (existing) existing.sections += section
        else evidence.push({ sections: section, name, response })
      }
    }
    await read({ ...context, tools: { ...context.tools, http, capture } })
    if (!names.size) throw Error('EMPTY_REPORT')
  }
  for (const { sections, name, response } of evidence) {
    await context.tools.capture.save(sections + '-' + name, response)
  }
}
