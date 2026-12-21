// Cochise County Recorder public guest forms. Only the original JPEGs enter the capture.
const root = 'https://thecountyrecorder.com/'
const clean = (s) => s.trim().replace(/\s+/g, ' ')
function date(iso) {
  if (
    typeof iso !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(iso) ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    throw Error('Invalid date')
  return iso.slice(5) + '-' + iso.slice(0, 4)
}
function validate(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'document,number,recorded' ||
    Object.values(row).some((x) => typeof x !== 'string') ||
    !/^[1-9]\d{0,9}$/.test(row.document) ||
    !/^\d{4}-\d{1,8}$/.test(row.number) ||
    !date(row.recorded) ||
    !row.number.startsWith(row.recorded.slice(0, 4) + '-')
  )
    throw Error('Expected an unchanged Cochise deed of trust row')
}
async function guest(tools, params) {
  if (params?.disclaimerApproved !== true || Object.keys(params).length !== 1)
    throw Error('Cochise public records disclaimer approval required')
  let current
  async function page(path, fields) {
    let payload = {}
    if (fields) {
      current('input[type=hidden][name]').each((_, el) => {
        payload[current(el).attr('name')] = current(el).attr('value') || ''
      })
      for (const [key, value] of Object.entries(fields)) {
        const field = current('[name$="$' + key + '"]')
        if (field.length !== 1) throw Error('Recorder form changed: ' + key)
        payload[field.attr('name')] = value
      }
    }
    const form = Object.entries(payload)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&')
    let url = root + path
    for (let n = 0; n < 4; n++) {
      if (current) await new Promise((resolve) => setTimeout(resolve, 1250))
      const r = await tools.http.request(
        n === 0 && fields
          ? {
              url,
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: form,
            }
          : { url, method: 'GET' },
      )
      if (r.status === 302) {
        const loc = r.headers.location ?? r.headers.Location
        const next = new URL(Array.isArray(loc) ? loc[0] : loc, url)
        if (
          !next.href.startsWith(root) ||
          !/^\/(?:Introduction|Disclaimer|Results|Image)\.aspx$/i.test(next.pathname)
        )
          throw Error('Unexpected Recorder redirect')
        url = next.href
        continue
      }
      if (r.status !== 200 || /captcha/i.test(r.text()))
        throw Error('Recorder unavailable HTTP ' + r.status)
      current = tools.cheerio.load(r.text())
      return current
    }
    throw Error('Too many Recorder redirects')
  }
  await page('Default.aspx')
  const az = await page('Default.aspx', {
    cboStates: '-1|AZ',
    cboCounties: '-1|',
    btnChangeState: 'Go',
  })
  if (!az('option[value="18|COCHISE"]').length) throw Error('County selection changed')
  const notice = await page('Default.aspx', {
    cboStates: '-1|AZ',
    cboCounties: '18|COCHISE',
    btnChangeCounty: 'Go',
  })
  const wording = clean(notice('body').text())
  if (
    !wording.includes('informational purposes only') ||
    !wording.includes('no guarantees of accuracy or reliability')
  )
    throw Error('Review disclaimer')
  const intro = await page('Disclaimer.aspx?RU=/Introduction.aspx', { btnAccept: 'Yes, I Accept' })
  if (
    !clean(intro('body').text()).includes('Cochise County, AZ') ||
    !intro('body').text().includes('Unofficial images are available for Public access')
  )
    throw Error('Public Cochise images not confirmed')
  return page
}
export async function list({ from, to, params, tools }) {
  date(from)
  date(to)
  if (from > to) throw Error('Reversed dates')
  const page = await guest(tools, params)
  const rows = [],
    seen = new Set()
  for (
    let day = from;
    day <= to;
    day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
  ) {
    const form = await page('Search.aspx')
    if (!form('option[value="5|DEED OF TRUST"]').length) throw Error('Unknown recording category')
    const d = date(day).replaceAll('-', '/')
    const $ = await page('Search.aspx', {
      tbDateStart: d,
      tbDateEnd: d,
      cboDocumentType: '5|DEED OF TRUST',
      cboDocumentGroup: '-1|',
      cboSubdivision: '-1|',
      btnSearchDocuments: 'Execute Search',
    })
    const banner = clean($('body').text())
    const count = /Document Count:\s*(\d+)/.exec(banner)
    const entries = $('tr.results-data-row')
    if (
      !count ||
      Number(count[1]) !== entries.length ||
      !banner.includes(date(day) + ' To ' + date(day))
    )
      throw Error('Incomplete or wrong recording day')
    for (const tr of entries.toArray()) {
      const cells = $(tr).children('td')
      const a = cells.eq(1).find('a')
      const document = /^Document\.aspx\?DK=(\d+)$/.exec(a.attr('href'))?.[1]
      const row = { document, number: clean(a.text()), recorded: day }
      validate(row)
      if (
        seen.has(document) ||
        clean(cells.eq(3).text()) !== 'DEED OF TRUST' ||
        !clean(cells.eq(2).text()).startsWith(date(day) + ' ')
      )
        throw Error('Conflicting recording')
      seen.add(document)
      rows.push(row)
    }
  }
  return { rows, portalTotal: rows.length }
}
export async function fetch({ input, params, tools }) {
  validate(input)
  const page = await guest(tools, params)
  const path = 'Document.aspx?DK=' + input.document
  const detail = await page(path)
  const field = (k) => detail('input[id$="_' + k + '"]').attr('value')
  const total = field('tbPageCount')
  if (
    field('tbReceptionNo') !== input.number ||
    !field('tbReceptionDate')?.startsWith(date(input.recorded) + ' ') ||
    field('tbDocumentType') !== 'DEED OF TRUST' ||
    !/^[1-9]\d*$/.test(total) ||
    !field('btnViewImage')
  )
    throw Error('Missing or conflicting recorded deed')
  const view = await page(path, { btnViewImage: field('btnViewImage') })
  const prefix = 'ImageHandler.ashx?DK=' + input.document + '&PN='
  if (
    view('img[id$="_Image2"]').attr('src') !== prefix + '1' ||
    !clean(view('body').text()).includes(input.number)
  )
    throw Error('Missing recorded images')
  for (let n = 1; n <= Math.min(4, Number(total)); n++) {
    await new Promise((resolve) => setTimeout(resolve, 1250))
    const r = await tools.http.request({
      method: 'GET',
      url: root + 'ImageHandler.ashx',
      multiValueQueryString: { DK: [input.document], PN: [String(n)] },
    })
    if (r.status !== 200 || r.type !== 'image/jpeg' || r.body[0] !== 255 || r.body[1] !== 216)
      throw Error('No original scan for page ' + n)
    await tools.capture.save(
      'deed-' + input.number + '-' + input.recorded + '-' + total + '-' + n,
      r,
    )
  }
}
