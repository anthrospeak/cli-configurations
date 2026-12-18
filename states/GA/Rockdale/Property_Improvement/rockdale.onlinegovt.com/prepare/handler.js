const base = 'https://rockdale.onlinegovt.com/case_status/'
const validDate = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
const validPermit = n => typeof n === 'string' && /^\d\d-\d{6}$/.test(n)
const validId = id => typeof id === 'string' && /^[1-9]\d*$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')

function date(value) {
  const day = clean(value).replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
  if (!validDate(day)) throw Error('Invalid permit date')
  return day
}

function identity(row) {
  if (!Array.isArray(row) || row.length !== 15 || !validId(row[14]) ||
      !validPermit(row[3]) || row[10] !== 'Issued' || date(row[8]) < date(row[7]))
    throw Error('Invalid issued permit')
  return { id: row[14], permit_number: row[3], date: date(row[7]) }
}

function readPermit(data, html, load) {
  if (Number(data.iTotalDisplayRecords) !== 1 || data.aaData?.length !== 1)
    throw Error('Expected one Rockdale permit')
  const row = data.aaData[0], key = identity(row)
  const $ = load(html)
  function field(label) {
    const cells = $('td.info_label').filter((i, el) => clean($(el).text()) === label + ' :')
    const value = cells.next('td')
    if (cells.length !== 1 || value.length !== 1 || value.hasClass('info_label'))
      throw Error('Missing or duplicate ' + label)
    return clean(value.text())
  }
  const parcel = field('APN#'), address = field('Location'), work = field('Description of Work')
  if (field('Permit Number') !== key.permit_number || field('Status') !== row[10] ||
      date(field('Date of Application')) !== key.date || date(field('Issued Date')) !== date(row[8]) ||
      !/^[0-9A-Z]{10}$/.test(parcel) || /^0+$/.test(parcel) || parcel !== row[1] ||
      !address || address !== clean(row[0]) || address !== clean(row[5]) ||
      work !== clean(row[6]) || !/^\d+(?:\.\d{1,2})?$/.test(row[9]))
    throw Error('Incomplete or conflicting permit details')
  return { ...key, address, parcel, work, issued: date(row[8]), fee: Number(row[9]) }
}

// Use the public case grid. The separate export/download feature is not used.
async function grid(tools, filter, offset) {
  const r = await tools.http.request({
    url: base + 'data/', method: 'GET',
    multiValueQueryString: {
      sEcho: ['1'], iDisplayStart: [String(offset)], iDisplayLength: ['25'],
      user_data: ['section=permits&' + filter],
    },
  })
  if (r.status !== 200) throw Error('Permit grid HTTP ' + r.status)
  return r
}

export async function list({ from, to, params, tools }) {
  if (!validDate(from) || !validDate(to) || from > to || Object.keys(params || {}).length)
    throw Error('Use only an inclusive permit application date range')
  const rows = [], ids = new Set(), numbers = new Set()
  let total
  for (let offset = 0; ; offset += 25) {
    const r = await grid(tools, 'start_date=' + from + '~' + to, offset)
    const data = r.json()
    if (total === undefined) total = Number(data.iTotalDisplayRecords)
    if (!Number.isSafeInteger(total) || total < 0 || total !== Number(data.iTotalDisplayRecords) ||
        !Array.isArray(data.aaData) || data.aaData.length !== Math.min(25, total - offset))
      throw Error('Incomplete or changing permit result set')
    for (const row of data.aaData) {
      if (!Array.isArray(row) || row.length !== 15 || !validId(row[14]) ||
          ids.has(row[14]) || date(row[7]) < from || date(row[7]) > to)
        throw Error('Unexpected case or date in permit grid')
      ids.add(row[14])
      if (row[10] !== 'Issued') continue
      const key = identity(row)
      if (numbers.has(key.permit_number)) throw Error('Duplicate permit number')
      numbers.add(key.permit_number)
      rows.push(key)
    }
    if (offset + 25 >= total) break
  }
  return { rows, listed_count: rows.length, portal_total: rows.length }
}

export async function fetch({ input, params, tools }) {
  if (!input || Object.keys(input).sort().join() !== 'date,id,permit_number' ||
      !validId(input.id) || !validPermit(input.permit_number) || !validDate(input.date) ||
      Object.keys(params || {}).length)
    throw Error('Expected an unchanged permit row')
  const result = await grid(tools, 'permit_no=' + input.permit_number, 0)
  const data = result.json()
  const key = identity(data.aaData?.[0])
  if (Number(data.iTotalDisplayRecords) !== 1 || data.aaData.length !== 1 ||
      key.permit_number !== input.permit_number || key.id !== input.id || key.date !== input.date)
    throw Error('Permit does not match list row')
  const page = await tools.http.request({
    url: base + 'viewcase/permits/' + key.id + '/case_status', method: 'GET',
  })
  if (page.status !== 200) throw Error('Permit detail HTTP ' + page.status)
  readPermit(data, page.text(), tools.cheerio.load)
  await tools.capture.save('grid', result)
  await tools.capture.save('detail', page)
}
