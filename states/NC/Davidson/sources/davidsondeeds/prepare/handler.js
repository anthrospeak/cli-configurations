const base = 'https://www.davidsondeeds.com/'

async function post(tools, path, fields) {
  const encode = (s) => encodeURIComponent(s).replace(/%20/g, '+')
  const response = await tools.http.request({
    url: base + path,
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: Object.entries(fields)
      .map(([k, v]) => encode(k) + '=' + encode(v))
      .join('&'),
  })
  if (response.status !== 200) throw Error('Registry search HTTP ' + response.status)
  return response.text()
}

function checkDate(date) {
  if (
    typeof date !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error('Expected a full recording date from 2000 onward')
}

async function daily(tools, date, rows) {
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const pick = await post(tools, 'davidsonNamePick.php', {
    search_type: 'Standard',
    party_type: 'Both',
    entity_type: 'Both',
    first_name: '',
    last_name: '',
    start_date: day,
    end_date: day,
    'instType[MORTGAGE][D/T]': 'D/T',
  })
  const count = /(\d+) Names Found/.exec(pick)
  if (!count || !pick.includes(day + ' - ' + day) || !pick.includes('MORTGAGE'))
    throw Error('Unverified register search')
  const fields = {}
  const $ = tools.cheerio.load(pick)
  $('input[name]').each((_, el) => {
    const key = $(el).attr('name')
    const value = $(el).attr('value')
    const id = /^entityID\[(\d+)\]$/.exec(key)
    if (id && id[1] === value) fields[key] = value
  })
  if (Object.keys(fields).length !== Number(count[1]) || Number(count[1]) > 2000)
    throw Error('Incomplete name selection')
  if (!Number(count[1])) return
  const total = /total_count'\).innerHTML\s*=\s*'(\d+)'/.exec(pick)
  if (!Number(total?.[1]) || Number(total[1]) > 2000) throw Error('Missing registry record count')
  for (const name of ['igheader', 'igquerystring', 'displaybutton']) {
    const value = $('input[name="' + name + '"]').attr('value')
    if (!value) throw Error('Register form changed')
    fields[name] = value
  }

  // The displayed index repeats deeds by party. Count the actual detail links,
  // since the name picker can count aliases that collapse on the display.
  const display = await post(tools, 'davidsonNameDisplay.php', fields)
  const table = tools.cheerio.load(display)
  let seen = 0
  table('a[href^="davidsonDetailScreen.php?inst_num="]').each((_, element) => {
    const link = table(element)
    const cells = link.closest('tr').children('td')
    if (link.parent().get(0) !== cells.get(0)) return // cross-reference
    const id = /inst_num=(20\d{8})$/.exec(link.attr('href'))?.[1]
    const ref = /^DE-(\d+)-(\d+)$/.exec(cells.eq(1).text().trim())
    if (
      !id ||
      !id.startsWith(date.slice(0, 4)) ||
      !ref ||
      link.text().trim() !== day ||
      cells.eq(2).text().trim() !== 'D/T'
    )
      throw Error('Unexpected daily deed record')
    const [, book, page] = ref
    const prior = rows.get(id)
    if (prior && (prior.book !== book || prior.page !== page || prior.date !== date))
      throw Error('Conflicting register entries')
    rows.set(id, { request_identifier: id, date, book, page })
    seen++
  })
  if (
    !seen ||
    seen >= 10000 ||
    seen !== (display.match(/<td>\s*<a href="davidsonDetailScreen\.php\?inst_num=/gi) || []).length
  )
    throw Error('Missing or truncated daily index')
}

async function accept(tools) {
  // Davidson Register of Deeds public search disclaimer, no warranty or liability.
  const form = await post(tools, 'davidsonNameSearch.php', { Accept: 'Accept' })
  if (!form.includes('davidsonNamePick.php') || !form.includes('instType[MORTGAGE][D/T]'))
    throw Error('Registry search unavailable')
}

export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length) throw Error('Only dates are supported')
  checkDate(from)
  checkDate(to)
  if (from > to) throw Error('Reversed date range')
  await accept(tools)
  const rows = new Map()
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86400000)
    await daily(tools, new Date(day).toISOString().slice(0, 10), rows)
  return { rows: [...rows.values()], listed_count: rows.size }
}

export async function fetch({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'book,date,page,request_identifier'
  )
    throw Error('Expected just one Davidson register row')
  const { book, page, date, request_identifier: id } = input
  checkDate(date)
  if (
    typeof id !== 'string' ||
    !/^20\d{8}$/.test(id) ||
    !id.startsWith(date.slice(0, 4)) ||
    ![book, page].every((v) => typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v))
  )
    throw Error('Invalid recorded instrument identifier')

  await accept(tools)
  const record = await tools.http.get(base + 'davidsonDetailScreen.php?inst_num=' + id)
  const $ = tools.cheerio.load(record.text())
  const info = $('body').clone()
  info.find('script,style').remove()
  info.find('br').replaceWith(' ')
  const label = info
    .find('td')
    .toArray()
    .map((el) => $(el).text())
    .join(' ')
    .replace(/\s+/g, ' ')
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const pdf = $('a').filter((_, a) => $(a).text().trim() === 'PDF')
  const href = pdf.attr('href')
  if (
    record.status !== 200 ||
    !record.text().includes('Instrument#: ' + id) ||
    !label.includes('Instrument Type DEED OF TRUST') ||
    !label.includes('DE ' + book + ' ' + page + ' File Date ' + day) ||
    pdf.length !== 1 ||
    !/^view_image\.php\?file=\d+&type=pdf&sessid=[a-zA-Z0-9]+$/.test(href)
  )
    throw Error('Registry detail does not confirm listed instrument')
  let result
  try {
    result = await tools.http.get(base + href)
  } catch {
    throw Error('Scan retrieval failed')
  }
  if (result.status !== 200 || result.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing recorded deed PDF')
  // Keep the original PDF untouched. Remove the ephemeral session parameter
  // from both request representations. Replay by instrument number via the public detail page.
  delete result.request.multiValueQueryString.sessid
  result.url = result.url.split('&sessid=')[0]
  await tools.capture.save('instrument-' + date + '-' + book + '-' + page, result)
}
