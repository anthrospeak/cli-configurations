// Mecklenburg County, NC, Register of Deeds (Aumentum Recorder). `list` searches a range of filing
// dates and reads every results page. `fetch` saves one listed record's free unofficial copy as
// "document" and its row of the results table as "index-record".
//
// Both need a browser passed with --cdp-url: the site refuses plain HTTP clients. They only use the
// free copy, never the basket, and stop for an operator when the site asks for anything else.
const root = 'https://meckrod.manatron.com'
const entry = root + '/RealEstate/SearchEntry.aspx'
const results = root + '/RealEstate/SearchResults.aspx'
const viewer = root + '/Controls/LTViewer.aspx'
const pageSize = 20

// Document types by the code in the results table, with the name of their box on the form.
const types = new Map([
  ['D/T', 'DEED OF TRUST'],
  ['MTG', 'MORTGAGE'],
  ['C/D/T', 'CORRECTED DEED OF TRUST'],
  ['S/D/T', 'SUPPLEMENTAL DEED OF TRUST'],
])

const restricted =
  /captcha|verify (?:that )?you are|human verification|checking your browser|just a moment|access (?:is )?denied|request blocked|session (?:has )?expired|acknowledge the disclaimer|(?:sign in|log ?in) (?:required|to continue)|(?:payment|purchase|subscription) required/i

function stop(why) {
  throw Error('Mecklenburg requires operator review: ' + why)
}

function browser(tools) {
  if (!tools.page) throw Error('Mecklenburg needs a browser: pass --cdp-url')
  return tools.page
}

// A page of the site, or the reason it is not one. The site's own pages never leave its origin.
function check(reply, what) {
  if (!reply) throw Error('Mecklenburg ' + what + ' failed')
  if (reply.url && new URL(reply.url).origin !== root) stop(what + ' left the site')
  if ([401, 402, 403, 407].includes(reply.status)) stop(what + ' was refused')
  if (reply.status !== 200) throw Error(`Mecklenburg ${what} failed: HTTP ${reply.status}`)
  return reply
}

function checkText(text, what) {
  if (restricted.test(text)) stop(what + ' is behind an access prompt')
}

const encode = (s) => encodeURIComponent(s).replace(/%20/g, '+')

/** Runs one search, narrowed to one instrument number when given, and leaves its first results page open. */
async function search(page, { from, to, codes, instrument = '' }) {
  check(await page.goto(entry), 'search form')
  checkText(await page.evaluate(() => document.body.innerText), 'search form')
  // The date and number boxes are widgets that keep their own state, so set them through their API.
  const ready = await page.evaluate(
    (dates, wanted, number) => {
      const controls = window.ig_controls ?? {}
      const pickers = [
        controls.cphNoMargin_f_ddcDateFiledFrom,
        controls.cphNoMargin_f_ddcDateFiledTo,
      ]
      const numbers = [
        controls.cphNoMargin_f_txtInstrumentNoFrom,
        controls.cphNoMargin_f_txtInstrumentNoTo,
      ]
      const boxes = [...document.querySelectorAll('input[name*="dclDocType"]')]
      const label = (box) => box.labels?.[0]?.textContent.trim()
      const chosen = wanted.map(([code, name]) =>
        boxes.find((box) => box.value === code && label(box) === name),
      )
      if ([...pickers, ...numbers].some((c) => !c) || chosen.some((box) => !box || box.disabled))
        return false
      for (const box of boxes) box.checked = chosen.includes(box)
      for (const box of numbers) box.set_value(number)
      return (
        numbers.every((box) => String(box.get_value() ?? '') === number) &&
        pickers.every((picker, i) => {
          const [y, m, d] = dates[i].split('-').map(Number)
          picker.set_value(new Date(y, m - 1, d))
          const set = picker.get_value()
          return set?.getFullYear() === y && set.getMonth() === m - 1 && set.getDate() === d
        })
      )
    },
    [from, to],
    codes.map((code) => [code, types.get(code)]),
    instrument,
  )
  if (!ready) throw Error('Unrecognized Mecklenburg search form')
  await page.click('input[name$="SearchButtons1$btnSearch"]')
  await page.waitForSelector('[id$="_TotalRows"]')
}

/** Lists the mortgages filed from `from` to `to`, both included. */
export async function list({ from, to, params, tools }) {
  const page = browser(tools)
  const codes = params?.docTypes?.length ? params.docTypes : ['D/T', 'MTG']
  if (codes.some((code) => !types.has(code))) throw Error('Invalid Mecklenburg document type')
  await search(page, { from, to, codes })

  const rows = []
  const seen = new Set()
  let portalTotal = 0
  for (let n = 1; n === 1 || rows.length < portalTotal; n++) {
    if (n > 1) check(await page.goto(results + '?pg=' + n), 'results page')
    const html = await page.content()
    const found = readPage(tools.cheerio.load(html), { from, to, codes, n })
    if (n > 1 && found.total !== portalTotal) throw Error('Mecklenburg total changed')
    portalTotal = found.total
    for (const row of found.rows) {
      if (seen.has(row.instrumentNumber)) throw Error('Duplicate Mecklenburg result')
      seen.add(row.instrumentNumber)
      rows.push(row)
    }
  }
  return { rows, portalTotal, truncated: false }
}

function readPage($, { from, to, codes, n }) {
  checkText($('body').text(), 'results page')
  const totals = new Set(
    $('[id$="_TotalRows"]')
      .toArray()
      .map((el) => $(el).text().trim())
      .filter(Boolean),
  )
  const [printed] = totals
  if (totals.size !== 1 || !/^\d+(?:,\d{3})*$/.test(printed))
    throw Error('Missing Mecklenburg record count')
  const total = Number(printed.replaceAll(',', ''))
  const link = 'a[href*="global_id="][href*="type=dtl"]'
  const rows = []
  for (const tr of new Set(
    $(link)
      .toArray()
      .map((a) => $(a).closest('tr')[0]),
  )) {
    const cells = $(tr).children('td')
    const value = (i) => cells.eq(i).text().replace(/\s+/g, ' ').trim()
    const globalId = new URL($(tr).find(link).attr('href'), results).searchParams.get('global_id')
    const [m, d, y] = value(8).split(' ')[0].split('/')
    const recordDate = `${y}-${m}-${d}`
    const instrumentNumber = value(5)
    const docTypeCode = value(10)
    if (
      !/^[A-Z]{3}\d{10}$/.test(globalId ?? '') ||
      !/^\d{10}$/.test(instrumentNumber) ||
      !/^\d{4}-\d\d-\d\d$/.test(recordDate) ||
      recordDate < from ||
      recordDate > to ||
      !codes.includes(docTypeCode) ||
      value(9) !== types.get(docTypeCode)
    )
      throw Error('Unexpected Mecklenburg result')
    rows.push({
      schemaVersion: 'elephant.mortgage-index.v1',
      state: 'NC',
      county: 'mecklenburg',
      recordDate,
      instrumentNumber,
      requestIdentifier: 'mecklenburg-or:' + instrumentNumber,
      book: value(6) || null,
      page: value(7) || null,
      docType: value(9),
      docTypeCode,
      source: {
        vendor: 'aumentum-recorder',
        globalId,
        capturedAt: new Date().toISOString(),
        record: { type: 'text/html', text: $.html(tr), url: results + '?pg=' + n },
      },
    })
  }
  if (rows.length !== Math.min(pageSize, total - (n - 1) * pageSize))
    throw Error('Incomplete Mecklenburg results page')
  return { total, rows }
}

/** Saves one listed record: its free unofficial copy and the register's own row. */
export async function fetch({ input: row, tools }) {
  const page = browser(tools)
  if (!tools.capture) throw Error('fetch needs the CLI capture tools')
  const { globalId, record } = row.source ?? {}
  if (
    row.county !== 'mecklenburg' ||
    !/^\d{10}$/.test(row.instrumentNumber ?? '') ||
    !/^\d{4}-\d\d-\d\d$/.test(row.recordDate ?? '') ||
    !types.has(row.docTypeCode) ||
    !/^[A-Z]{3}\d{10}$/.test(globalId ?? '')
  )
    throw Error('missing: Invalid Mecklenburg identity')
  if (!record?.text) throw Error('Row has no clerk record: list its day again')

  // The viewer shows only records of the session's last search, so search for this one again.
  const codes = [row.docTypeCode]
  const day = { from: row.recordDate, to: row.recordDate, codes }
  await search(page, { ...day, instrument: row.instrumentNumber })
  const found = readPage(tools.cheerio.load(await page.content()), { ...day, n: 1 }).rows
  if (found.length !== 1 || found[0].source.globalId !== globalId)
    throw Error('missing: Mecklenburg no longer lists this record')
  // The site answers this with a redirect to the viewer's page, which page.fetch refuses.
  const opened = await page.evaluate(async (url) => {
    const reply = await window.fetch(url)
    return { status: reply.status, url: reply.url }
  }, `${results}?global_id=${globalId}&type=img`)
  if (!check(opened, 'record').url.endsWith('/SearchImage.aspx'))
    throw Error('Mecklenburg did not open the record')
  const html = check(await page.fetch(viewer), 'viewer').text()
  const $ = tools.cheerio.load(await html)
  const shown = $('#lblInstNum').text().trim()
  const pages = $('#pageList input[type=checkbox]').length
  const free = $('#pnlFreePrint input[value=I]').length && $('#lblFreePrint').text().trim()
  if (shown !== row.instrumentNumber || !pages) {
    checkText($('body').text(), 'viewer')
    throw Error('The Mecklenburg viewer shows another record')
  }
  // The free copy must still be free: this is the only option the script ever asks for.
  if (free !== 'Free Unofficial copy') stop('the free copy is not offered')

  const items = `?t=I&id=${globalId}&pgs=1 - ${pages}&rnd=${Math.random()}`
  const ordered = await check(
    await page.fetch(viewer, {
      method: 'POST',
      body: 'requestType=I&selectedItems=' + encode(items),
    }),
    'copy request',
  ).text()
  const path = /^OK:(\/Controls\/PrintHelper\.aspx\?t=ond&id=\d+)$/.exec(ordered.trim())?.[1]
  if (!path) stop('the copy request was answered with: ' + ordered.slice(0, 200))
  check(await page.fetch(root + path), 'copy')
  const pdf = check(
    await page.fetch(`${root}/Controls/printHelper.aspx?r=${Math.random()}`),
    'copy',
  )
  if (String.fromCharCode(...pdf.body.subarray(0, 5)) !== '%PDF-')
    throw Error('Expected a Mecklenburg PDF')
  await tools.capture.save('document', pdf)

  const body = Buffer.from(record.text)
  await tools.capture.save('index-record', {
    status: 200,
    headers: {},
    type: record.type,
    url: record.url,
    body,
    encoded: base64(body),
  })
}

/** The CLI's Buffer cannot encode base64. */
function base64(bytes) {
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let text = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    text += digits[n >> 18] + digits[(n >> 12) & 63] + digits[(n >> 6) & 63] + digits[n & 63]
  }
  const padding = (3 - (bytes.length % 3)) % 3
  return text.slice(0, text.length - padding) + '='.repeat(padding)
}
