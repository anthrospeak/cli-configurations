const base = 'https://forsythdeeds.com/'
const imageUrl = base + 'view_image.php?file=re/'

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
  const pick = await post(tools, 'forsythNamePick.php', {
    search_type: 'Standard',
    sort_type: 'Date',
    party_type: 'Both',
    entity_type: 'Both',
    first_name: '',
    last_name: '',
    start_date: day,
    end_date: day,
    'instType[InstCodes][D/T]': 'D/T',
  })
  const count = /(\d+) Names Found/.exec(pick)
  if (!count || !pick.includes(day + ' - ' + day) || !pick.includes('D/T'))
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
  // The display repeats a deed for each indexed party. Only the date link
  // identifies the instrument. Other links in the row are cross-references.
  const display = await post(tools, 'forsythNameDisplay.php', fields)
  let seen = 0
  const row =
    /<tr[^>]*>\s*<td>\s*<a href="forsythDetailScreen\.php\?inst_num=(\d{10})">\s*([^<]+)<\/a><\/td>\s*<td>RE-(\d+)-(\d+)\s*(?:&nbsp;)?<\/td>\s*<td>([^<]+)<\/td>([\s\S]*?)<\/tr>/gi
  for (const [, id, recorded, book, page, type, rest] of display.matchAll(row)) {
    const image =
      'view_image.php?file=re/' + book.padStart(6, '0') + '/' + page.padStart(6, '0') + '.tif&type=pdf'
    if (
      !rest.includes(image) ||
      recorded.trim() !== day ||
      !id.startsWith(date.slice(0, 4)) ||
      type.replace(/&nbsp;/g, '').trim() !== 'DEED OF TRUST'
    )
      throw Error('Unexpected daily register entry')
    const prior = rows.get(id)
    if (prior && (prior.book !== book || prior.page !== page || prior.date !== date))
      throw Error('Conflicting register entries')
    rows.set(id, { request_identifier: id, date, book, page })
    seen++
  }
  if (seen !== Number(total[1])) throw Error('Incomplete registry index ' + seen + '/' + total[1])
}

export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length) throw Error('Only dates are supported')
  checkDate(from)
  checkDate(to)
  if (from > to) throw Error('Reversed date range')
  // Forsyth Register of Deeds public search disclaimer (no warranty or liability).
  const form = (await tools.http.get(base + 'forsythNameSearch.php?Accept=Accept')).text()
  if (!form.includes('forsythNamePick.php')) throw Error('Registry search unavailable')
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
    throw Error('Expected just one Forsyth register row')
  const { book, page, date, request_identifier: id } = input
  checkDate(date)
  if (
    typeof id !== 'string' ||
    !/^20\d{8}$/.test(id) ||
    !id.startsWith(date.slice(0, 4)) ||
    ![book, page].every((v) => typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v))
  )
    throw Error('Invalid recorded instrument identifier')
  const response = await tools.http.get(
    imageUrl + book.padStart(6, '0') + '/' + page.padStart(6, '0') + '.tif&type=pdf',
  )
  if (response.status !== 200 || !response.body.subarray(0, 512).toString().includes('%PDF-'))
    throw Error('Expected a recorded image, HTTP ' + response.status)
  // The transform checks the stamped date, instrument and book/page against the index.
  await tools.capture.save('instrument-' + date, response)
}
