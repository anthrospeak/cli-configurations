// Mecklenburg County, NC, Register of Deeds (Aumentum Recorder). `list` searches a range of filing
// dates and reads every results page. `fetch` saves one listed record's free unofficial copy as
// "document-<globalId>" and its unmodified detail page as "index-record".
//
// Both need a browser passed with --cdp-url: the site refuses plain HTTP clients. They only use the
// free copy, never the basket, and stop for an operator when the site asks for anything else.
import { createHash } from 'node:crypto'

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

function validDay(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}

function checkResults(page, n) {
  const url = page.url()
  if (url !== results + '?pg=' + n && !(n === 1 && url === results)) stop('unexpected results URL')
  return url
}

function browser(tools) {
  if (!tools.page) throw Error('Mecklenburg needs a browser: pass --cdp-url')
  return tools.page
}

// A page of the site, or the reason it is not one. The site's own pages never leave its origin.
function check(reply, what) {
  if (!reply) throw Error('Mecklenburg ' + what + ' failed')
  if (reply.url && new URL(reply.url).origin !== root) stop(what + ' left the site')
  if ([401, 402, 403, 407, 429].includes(reply.status)) stop(what + ' was refused')
  if (reply.status !== 200) throw Error(`Mecklenburg ${what} failed: HTTP ${reply.status}`)
  return reply
}

function checkText(text, what) {
  if (restricted.test(text)) stop(what + ' is behind an access prompt')
}

const encode = (s) => encodeURIComponent(s).replace(/%20/g, '+')

// A new recorder session redirects the search to the public welcome page.
// Pin its complete visible text, then recheck in the same browser turn as the click.
async function openSearch(page, params) {
  if (Object.keys(params ?? {}).some((key) => key !== 'disclaimerApproved'))
    throw Error('Unexpected workflow parameters')
  check(await page.goto(entry), 'search form')
  if (page.url() === root + '/') {
    if (params?.disclaimerApproved !== true) stop('set params.disclaimerApproved only after review')
    const notice = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').trim())
    if (
      createHash('sha256').update(notice).digest('hex') !==
      'b5c9504b1bd6be4dd38c1518995c65cf64d99c83370ab9fd1bfe3f86e7b9fa40'
    )
      stop('welcome notice changed')
    const clicked = await page.evaluate((home, expected) => {
      const links = document.querySelectorAll('#cph1_pnlAccept a#cph1_lnkAccept')
      if (
        location.href !== home ||
        document.body.innerText.replace(/\s+/g, ' ').trim() !== expected ||
        document.querySelector('[id*=captcha i],iframe[src*=captcha i]') ||
        links.length !== 1 ||
        links[0].closest('form')?.action !== home ||
        links[0].innerText.trim() !== 'Click here to acknowledge the disclaimer and enter the site.'
      )
        return false
      links[0].click()
      return true
    }, root + '/', notice)
    if (!clicked) stop('unexpected acknowledgment page or challenge')
    // The URL changes before the date widgets and document types have loaded.
    for (let i = 0; ; i++) {
      if (i === 150) stop('search form did not load after acknowledgment')
      try {
        const url = new URL(page.url())
        if (url.origin !== root || (url.pathname !== '/' && url.origin + url.pathname !== entry))
          stop('unexpected acknowledgment destination')
        if (url.pathname !== '/' && (await page.evaluate(() => document.readyState === 'complete'))) break
      } catch (e) {
        if (!/execution context|context with specified id|target navigated or closed/i.test(e.message))
          throw e
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  checkText(await page.evaluate(() => document.body.innerText), 'search form')
}

/** Runs one search, narrowed to one instrument number when given, and leaves its first results page open. */
async function search(page, { from, to, codes, instrument = '' }, params) {
  await openSearch(page, params)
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
  if (!validDay(from) || !validDay(to) || from > to) throw Error('Invalid Mecklenburg search dates')
  const page = browser(tools)
  const codes = ['D/T', 'MTG']
  if (codes.some((code) => !types.has(code))) throw Error('Invalid Mecklenburg document type')
  await search(page, { from, to, codes }, params)

  const rows = []
  const seen = new Set()
  let portalTotal = 0
  for (let n = 1; n === 1 || rows.length < portalTotal; n++) {
    if (n > 1) check(await page.goto(results + '?pg=' + n), 'results page')
    checkResults(page, n)
    const html = await page.content()
    const found = readPage(tools.cheerio.load(html), { from, to, codes, n })
    if (n > 1 && found.total !== portalTotal) throw Error('Mecklenburg total changed')
    portalTotal = found.total
    for (const row of found.rows) {
      if (seen.has(row.instrumentNumber) || seen.has(row.source.globalId))
        throw Error('Duplicate Mecklenburg result')
      seen.add(row.instrumentNumber)
      seen.add(row.source.globalId)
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
    const details = cells
      .find(link)
      .toArray()
      .map((a) => new URL($(a).attr('href'), results))
    const globalId = details[0]?.searchParams.get('global_id')
    if (
      details.some(
        (u) =>
          u.origin + u.pathname !== results ||
          u.searchParams.getAll('type').length !== 1 ||
          u.searchParams.get('type') !== 'dtl' ||
          u.searchParams.getAll('global_id').length !== 1 ||
          u.searchParams.get('global_id') !== globalId,
      ) ||
      (value(23) && value(23) !== globalId)
    )
      throw Error('Conflicting Mecklenburg clerk ID')
    const [m, d, y] = value(8).split(' ')[0].split('/')
    const recordDate = `${y}-${m}-${d}`
    const instrumentNumber = value(5)
    const docTypeCode = value(10)
    if (
      !/^[A-Z]{3}\d{10}$/.test(globalId ?? '') ||
      !/^\d{10}$/.test(instrumentNumber) ||
      !validDay(recordDate) ||
      value(8).split(' ')[0] !== [m, d, y].join('/') ||
      [value(6), value(7)].some((v) => v && !/^\d+$/.test(v)) ||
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
      request_identifier: 'mecklenburg-or:' + instrumentNumber,
      book: value(6) || null,
      page: value(7) || null,
      docType: value(9),
      docTypeCode,
      source: { vendor: 'aumentum-recorder', globalId },
    })
  }
  if (rows.length !== Math.min(pageSize, total - (n - 1) * pageSize))
    throw Error('Incomplete Mecklenburg results page')
  return { total, rows }
}

/** Saves one listed record: its free unofficial copy and the register's detail page. */
// Only the listed selectors are accepted. Never repackage caller-supplied HTML as evidence.
export async function fetch({ input: row, tools, params }) {
  const { globalId } = row?.source ?? {}
  if (
    row?.county !== 'mecklenburg' ||
    row.state !== 'NC' ||
    row.schemaVersion !== 'elephant.mortgage-index.v1' ||
    typeof row.instrumentNumber !== 'string' ||
    !/^\d{10}$/.test(row.instrumentNumber) ||
    row.request_identifier !== 'mecklenburg-or:' + row.instrumentNumber ||
    !validDay(row.recordDate) ||
    !types.has(row.docTypeCode) ||
    row.docType !== types.get(row.docTypeCode) ||
    row.source?.vendor !== 'aumentum-recorder' ||
    !/^[A-Z]{3}\d{10}$/.test(globalId ?? '') ||
    Object.keys(row.source).length !== 2 ||
    Object.keys(row).some(
      (key) =>
        ![
          'schemaVersion',
          'state',
          'county',
          'recordDate',
          'instrumentNumber',
          'request_identifier',
          'book',
          'page',
          'docType',
          'docTypeCode',
          'source',
        ].includes(key),
    )
  )
    throw Error('missing: Invalid Mecklenburg list input')
  const page = browser(tools)
  if (!tools.capture) throw Error('fetch needs the CLI capture tools')

  // Recheck the exact listing in this session before opening the detail page and viewer.
  const day = { from: row.recordDate, to: row.recordDate, codes: [row.docTypeCode] }
  await search(page, { ...day, instrument: row.instrumentNumber }, params)
  checkResults(page, 1)
  const { rows } = readPage(tools.cheerio.load(await page.content()), { ...day, n: 1 })
  if (
    rows.length !== 1 ||
    rows[0].source.globalId !== globalId ||
    Object.keys(rows[0]).some((k) => k !== 'source' && rows[0][k] !== row[k])
  )
    throw Error('missing: Mecklenburg no longer lists this record')
  // Both record and viewer use a same-origin redirect, which page.fetch refuses.
  const follow = (type) =>
    page.evaluate(async (url) => {
      const reply = await window.fetch(url)
      return { status: reply.status, url: reply.url }
    }, results + '?global_id=' + globalId + '&type=' + type)
  const detailUrl = root + '/RealEstate/SearchDetail.aspx'
  if (check(await follow('dtl'), 'record').url !== detailUrl)
    throw Error('Mecklenburg did not open the record')
  const detail = check(await page.fetch(detailUrl), 'record')
  const detailPage = tools.cheerio.load(await detail.text())
  checkText(detailPage('body').text(), 'record')
  const listed = detailPage('[id$="_txtInstrumentNo"]')
  if (detail.url !== detailUrl || listed.length !== 1 || listed.text().trim() !== row.instrumentNumber)
    throw Error('The Mecklenburg detail page shows another record')
  if (check(await follow('img'), 'viewer').url !== root + '/RealEstate/SearchImage.aspx')
    throw Error('Mecklenburg did not open the viewer')
  const html = check(await page.fetch(viewer), 'viewer').text()
  const $ = tools.cheerio.load(await html)
  checkText($('body').text(), 'viewer')
  const shown = $('#lblInstNum').text().trim()
  const pages = $('#pageList input[type=checkbox]').length
  const free =
    $('#pnlFreePrint input[value=I]:not([disabled])').length === 1 &&
    $('#lblFreePrint').text().trim()
  if (shown !== row.instrumentNumber || !pages) {
    throw Error('The Mecklenburg viewer shows another record')
  }
  // The free copy must still be free: this is the only option the script ever asks for.
  if (free !== 'Free Unofficial copy') stop('the free copy is not offered')

  const items = `?t=I&id=${globalId}&pgs=1 - ${Math.min(4, pages)}&rnd=${Math.random()}`
  const ordered = await check(
    await page.fetch(viewer, {
      method: 'POST',
      body: 'requestType=I&selectedItems=' + encode(items),
    }),
    'copy request',
  ).text()
  const path = /^OK:(\/Controls\/PrintHelper\.aspx\?t=ond&id=\d+)$/.exec(ordered.trim())?.[1]
  if (!path) stop('unexpected copy response')
  check(await page.fetch(root + path), 'copy')
  const pdf = check(
    await page.fetch(`${root}/Controls/printHelper.aspx?r=${Math.random()}`),
    'copy',
  )
  if (String.fromCharCode(...pdf.body.subarray(0, 5)) !== '%PDF-')
    throw Error('Expected a Mecklenburg PDF')
  await tools.capture.save('document-' + globalId.toLowerCase(), pdf)

  await tools.capture.save('index-record', detail)
}
