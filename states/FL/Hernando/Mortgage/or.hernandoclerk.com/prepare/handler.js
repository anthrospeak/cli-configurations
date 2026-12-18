import { createHash } from 'node:crypto'
const base = 'https://or.hernandoclerk.com/LandmarkWeb/'
const dateOk = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d
const iso = (d) => d.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
function record(text, load) {
  const $ = load(text)
  function values(label) {
    const t = $('td.boldTD').filter((_, el) => $(el).text().trim() === label)
    if (t.length > 1) throw Error('Conflicting Clerk detail for ' + label)
    return (t.next('td').html() || '')
      .split(/<br\s*\/?>/i)
      .map((s) => $('<div>').html(s).text().replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  }
  function one(label) {
    const parts = values(label)
    if (parts.length > 1) throw Error('Ambiguous ' + label)
    return parts[0] || ''
  }
  const ids = [...text.matchAll(/var docId = '(\d+)'/g)]
  const bookPage = /^OR (\d+) \/ (\d+)$/.exec(one('Book/Page'))
  const instrument = one('Instrument #'),
    date = iso(one('Record Date').split(' ')[0]),
    kind = one('Doc Type'),
    count = Number(one('Number of Pages'))
  if (
    ids.length !== 1 ||
    !bookPage ||
    !/^\d+$/.test(instrument) ||
    !dateOk(date) ||
    !/^MORTGAGE(?:X?[1-6]?| \(INTG TAX ON NEW MONEY ONLY\))$/.test(kind) ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 1000
  )
    throw Error('Invalid mortgage detail')
  return { id: ids[0][1], instrument, date, kind, book: bookPage[1], page: bookPage[2], count, values, one }
}
async function request(tools, path, fields) {
  const res = await tools.http.request({
    url: base + path,
    ...(fields
      ? {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-requested-with': 'XMLHttpRequest',
          },
          body: Object.entries(fields)
            .map(([k, v]) => k + '=' + encodeURIComponent(v))
            .join('&'),
        }
      : {}),
  })
  if (path === 'Document/Index' && res.status === 302 && res.headers.location === '/LandmarkWeb/Search/Index')
    return request(tools, 'Search/Index')
  if (res.status !== 200) throw Error('Clerk HTTP ' + res.status + ' ' + path.split('?')[0])
  if (
    res.type !== 'image/png' &&
    /invalid captcha|data-sitekey|verify you are human|access denied|session expired|login required|purchase required/i.test(
      res.text(),
    )
  )
    throw Error('Clerk requires operator review')
  return res
}
async function open(params, tools) {
  if (params?.disclaimerApproved !== true || Object.keys(params).length !== 1)
    throw Error('Hernando Clerk requires disclaimerApproved only')
  const home = (await request(tools, '')).text()
  const notice = home
    .split('<h3>Disclaimer</h3>')[1]
    ?.split('<div class="modal-footer"')[0]
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (
    !notice ||
    createHash('sha256').update(notice).digest('hex') !==
      'aef45583890ff85b69d4190ac456ecf723de89b773aa23c08bc3e9e9b424d7eb' ||
    !home.includes('onclick="SetDisclaimer();"')
  )
    throw Error('Review changed Clerk disclaimer')
  await request(tools, 'Search/SetDisclaimer', {})
}
export async function list({ from, to, params, tools }) {
  if (!dateOk(from) || !dateOk(to) || from > to) throw Error('Invalid recording dates')
  await open(params, tools)
  const form = await request(
    tools,
    'search/index?theme=.blue&section=searchCriteriaDocuments&quickSearchSelection=',
  )
  const doctype = /<option value="([\d,]+)">Mortgage<\/option>/.exec(form.text())?.[1]
  if (!doctype) throw Error('Missing Clerk Mortgage category')
  const rows = [],
    seen = new Set()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10),
      day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
    const search = await request(tools, 'Search/DocumentTypeSearch', {
      doctype,
      beginDate: day,
      endDate: day,
      recordCount: '2000',
      exclude: 'false',
      ReturnIndexGroups: 'false',
      townName: '',
      mobileHomesOnly: 'false',
    })
    if (!search.text().includes('GetSearchResults')) throw Error('Unexpected Clerk search result')
    const result = (await request(tools, 'Search/GetSearchResults', { draw: 1, start: 0, length: -1 })).json()
    if (
      !Array.isArray(result.data) ||
      result.data.length !== result.recordsTotal ||
      result.recordsFiltered !== result.recordsTotal ||
      result.recordsTotal >= 2000
    )
      throw Error('Incomplete daily mortgage results')
    for (const r of result.data) {
      const id = /^doc_(\d+)_\d+$/.exec(r.DT_RowId)?.[1]
      const kind = r[8]?.replace(/^nobreak_/, ''),
        instrument = r[12]?.replace(/^nobreak_/, '')
      if (
        !id ||
        r[26] !== 'hidden_' + id ||
        r[7] !== 'nobreak_' + day ||
        r[9] !== 'OR' ||
        !/^MORTGAGE/.test(kind) ||
        !/^\d+$/.test(instrument) ||
        !/^\d+$/.test(r[10]) ||
        !/^\d+$/.test(r[11]) ||
        seen.has(id) ||
        seen.has('OR' + instrument)
      )
        throw Error('Conflicting mortgage index record')
      seen.add(id)
      seen.add('OR' + instrument)
      rows.push({ id, instrument, date, kind, book: r[10], page: r[11] })
    }
  }
  return { rows, portal_total: rows.length, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'book,date,id,instrument,kind,page' ||
    !dateOk(input.date) ||
    !['id', 'instrument', 'book', 'page'].every(
      (k) => typeof input[k] === 'string' && /^\d+$/.test(input[k]),
    ) ||
    !/^MORTGAGE(?:X?[1-6]?| \(INTG TAX ON NEW MONEY ONLY\))$/.test(input.kind)
  )
    throw Error('Expected unchanged mortgage list row')
  await open(params, tools)
  // Initialize the Clerk viewer for this single record. Keep temporary print links out of evidence.
  await request(tools, 'Document/Index', { id: input.id, row: '1', navigationType: '' })
  const response = await request(tools, 'Document/GetDocumentInformation', { id: input.id })
  const text = response.text()
  if (/(?:[a-zA-Z0-9+/]{100,}|sessionid|access_token|password|PrintDoc\()/i.test(text))
    throw Error('Unexpected session material in Clerk detail')
  const d = record(text, tools.cheerio.load)
  // The grid pads OR pages to four digits. The single-record viewer omits the leading zeros.
  if (Object.keys(input).some((k) => input[k] !== (k === 'page' ? d.page.padStart(4, '0') : d[k])))
    throw Error('Clerk detail differs from list row')
  await tools.capture.save('record', response)
  for (let p = 1; p <= Math.min(4, d.count); p++) {
    const image = await request(
      tools,
      'Document/GetDocumentImage/?documentId=' + d.id + '&index=0&pageNum=' + p + '&type=normal&rotate=0',
    )
    if (
      image.type !== 'image/png' ||
      image.body.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      image.body.subarray(-12).toString('hex') !== '0000000049454e44ae426082'
    )
      throw Error('Missing or truncated Clerk scan')
    await tools.capture.save('page-' + p, image)
  }
}
