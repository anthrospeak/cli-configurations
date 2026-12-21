// Norfolk Registry recorded land, Entry Date search and individual public (marked) pages.
const host = 'https://www.norfolkresearch.org'
const path = '/ALIS/WW400R.HTM'
function date(d) {
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    !Number.isFinite(Date.parse(d)) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error('Expected ISO date')
  return d
}
async function page(tools, query) {
  const reply = await tools.http.request({
    method: 'GET',
    url: host + path,
    multiValueQueryString: Object.fromEntries(
      Object.entries(query).map(([k, v]) => [k, [v]]),
    ),
  })
  if (reply.status !== 200) throw Error('Registry HTTP ' + reply.status)
  return reply
    .text()
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;|&#160;|\s+/g, ' ')
}
async function day(tools, issued, requested) {
  const [y, m, d] = date(issued).split('-')
  const query = {
    W9FDTA: m + d + y,
    W9TDTA: m + d + y,
    W9ABR: 'MTG',
    W9TOWN: '*ALL',
    WSHTNM: 'WW413R00',
    WSIQTP: 'LR13AP',
    WSKYCD: 'E',
  }
  const found = new Map()
  for (;;) {
    const html = await page(tools, query)
    if (
      !html.includes(m + '-' + d + '-' + y) ||
      !html.includes('Rec Land Entry Date Search Results') ||
      !html.includes('MORTGAGE')
    )
      throw Error('Unverified entry-date search')
    const records = html.split('Bk-Pg:').slice(1)
    if (!records.length && html.includes('No (more) matches found')) break
    if (!records.length) throw Error('No verified recorded mortgages')
    for (const chunk of records) {
      const ref = /^(\d+)-(\d+)\b/.exec(chunk)
      const stamp = /Recorded: (\d\d-\d\d-\d{4}).{1,80}?Inst #: (\d+)\b/.exec(
        chunk,
      )
      const count = /Pages in document: (\d+)/.exec(chunk)
      const link =
        /href="\/ALIS\/WW400R.HTM\?WSIQTP=LR13I&W9RCCY=(\d{4})&W9RCMM=(\d\d)&W9RCDD=(\d\d)&W9CTLN=(\d+)&WSKYCD=B&W9IMID=([A-Z0-9.]+)"/.exec(
          chunk,
        )
      if (
        !ref ||
        !stamp ||
        stamp[1] !== m + '-' + d + '-' + y ||
        !count ||
        !Number(count[1]) ||
        !link ||
        link.slice(1, 4).join('-') !== issued ||
        !chunk.includes('W9ABR=MTG&')
      )
        throw Error('Unresolved mortgage row ' + (found.size + 1))
      const row = {
        request_identifier: stamp[2],
        issued,
        book: ref[1],
        page: ref[2],
      }
      if (found.has(row.request_identifier))
        throw Error('Duplicate recorded instrument')
      found.set(row.request_identifier, row)
      if (requested === row.request_identifier)
        return {
          row,
          total: Number(count[1]),
          image: {
            WSIQTP: 'LR13I',
            W9RCCY: y,
            W9RCMM: m,
            W9RCDD: d,
            W9CTLN: link[4],
            WSKYCD: 'B',
            W9IMID: link[5],
          },
        }
    }
    if (!html.includes("'LR13N'")) break
    const cursor = /name="W9CTLN" id="W9CTLN" value="(\d+)"/.exec(html)?.[1]
    // At the end of a day, the registry keeps Next enabled but advances the hidden cursor to the next recording date.
    const nextDate = ['W9RCCY', 'W9RCMM', 'W9RCDD']
      .map(
        (k) =>
          new RegExp('name="' + k + '" id="' + k + '" value="([0-9]+)"').exec(
            html,
          )?.[1],
      )
      .join('-')
    if (date(nextDate) > issued) break
    if (
      nextDate !== issued ||
      !cursor ||
      Number(cursor) <= Number(query.W9CTLN || 0)
    )
      throw Error(
        'Invalid pagination cursor ' +
          found.size +
          ' ' +
          cursor +
          ' ' +
          query.W9CTLN,
      )
    Object.assign(query, {
      WSHTNM: 'WW413R01',
      WSIQTP: 'LR13N',
      W9CTLN: cursor,
      W9RCCY: y,
      W9RCMM: m,
      W9RCDD: d,
      WSWVER: '2',
    })
  }
  if (requested) throw Error('Missing registry mortgage')
  return [...found.values()]
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(from) > date(to))
    throw Error('Only ordered dates are accepted')
  const rows = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000)
    rows.push(...(await day(tools, new Date(t).toISOString().slice(0, 10))))
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'book,issued,page,request_identifier' ||
    !['book', 'page', 'request_identifier'].every(
      (k) => typeof input[k] === 'string' && /^\d+$/.test(input[k]),
    )
  )
    throw Error('Expected an unchanged registry row')
  const { row, total, image } = await day(
    tools,
    input.issued,
    input.request_identifier,
  )
  if (Object.keys(row).some((k) => row[k] !== input[k]))
    throw Error('Conflicting registry row')
  const html = await page(tools, image)
  const list = Array.from(
    html.matchAll(
      /Pg +(\d+) *<\/td><td><a href="(\/WwwImg\/[A-Z0-9]+\.PDF)"/gi,
    ),
  )
  if (
    list.length !== total ||
    !html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .includes('Book - Page ' + row.book + '-' + row.page) ||
    new Set(list.map((m) => m[2])).size !== total
  )
    throw Error('Unverified registry page list ' + list.length + '/' + total)
  for (let i = 0; i < Math.min(4, total); i++) {
    if (+list[i][1] !== Number(row.page) + i)
      throw Error('Page sequence conflict')
    const reply = await tools.http.get(host + list[i][2])
    if (
      reply.status !== 200 ||
      reply.body.subarray(0, 5).toString() !== '%PDF-'
    )
      throw Error('Original page unavailable')
    await tools.capture.save(
      'scan-' + row.book + '-' + row.page + '-' + total + '-' + (i + 1),
      reply,
    )
  }
}
