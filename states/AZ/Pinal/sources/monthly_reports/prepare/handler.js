// Select reports by the last day covered. Issued Date is read only from the workbook.
const index = 'https://www.pinal.gov/1421/Monthly-Reports'
const months = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

function date(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s) ||
      new Date(s).toISOString().slice(0, 10) !== s) throw Error('Expected ISO date')
  return s
}

async function directory(tools) {
  if (!tools.page) throw Error('Pinal monthly reports require a browser session')
  // A list and its fetches can share the open directory in one browser session.
  if (await tools.page.url() !== index) {
    const res = await tools.page.goto(index)
    if (res.status !== 200 || res.url !== index) throw Error('Monthly reports HTTP ' + res.status)
  }
  const $ = tools.cheerio.load(await tools.page.content())
  return (end) => {
    const year = end.slice(0, 4)
    const month = months[Number(end.slice(5, 7)) - 1]
    const matches = []
    $('div.relatedDocuments').each((_, group) => {
      if ($(group).find('header h2').text().trim().toLowerCase() !== year + ' permit reports') return
      $(group).find('a.fileType.xls').each((_, link) => {
        const path = ($(link).attr('href') || '').replace(/^https:\/\/www\.pinal\.gov/, '')
        const match = /^\/DocumentCenter\/View\/(\d+)\/-?([A-Za-z]+)-Pe(?:r)?mit-Excel(?:-File)?$/.exec(path)
        if (!match || match[2] !== month) return
        if ($(link).closest('li').attr('data-documentid') !== match[1] ||
            !$(link).text().trim().startsWith(month + ' ')) throw Error('Conflicting report link')
        matches.push('https://www.pinal.gov' + path)
      })
    })
    if (matches.length !== 1) throw Error('Missing or ambiguous Pinal workbook for ' + end)
    return matches[0]
  }
}

export async function list({ from, to, tools, params, ...extra }) {
  if (Object.keys(params || {}).length || Object.keys(extra).length || date(from) > date(to))
    throw Error('Expected a date range only')
  const d = new Date(from)
  d.setUTCMonth(d.getUTCMonth() + 1, 0)
  if (d.toISOString().slice(0, 10) > to) return []
  const lookup = await directory(tools)
  const rows = []
  while (d.toISOString().slice(0, 10) <= to) {
    const report_end = d.toISOString().slice(0, 10)
    rows.push({ report_end, url: lookup(report_end) })
    d.setUTCMonth(d.getUTCMonth() + 2, 0)
  }
  return rows
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length || Object.keys(input || {}).sort().join(',') !== 'report_end,url')
    throw Error('Expected the unchanged monthly report row')
  const d = new Date(date(input.report_end))
  d.setUTCDate(d.getUTCDate() + 1)
  if (d.getUTCDate() !== 1) throw Error('Expected a report month end')
  const lookup = await directory(tools)
  const url = lookup(input.report_end)
  if (input.url !== url) throw Error('Monthly report link changed')
  const res = await tools.page.fetch(url)
  if (res.status !== 200 || res.url !== url || res.body[0] !== 80 || res.body[1] !== 75)
    throw Error('Missing Pinal XLSX or unexpected verification page')
  await tools.capture.save('permits-' + input.report_end.slice(0, 7), res)
}
