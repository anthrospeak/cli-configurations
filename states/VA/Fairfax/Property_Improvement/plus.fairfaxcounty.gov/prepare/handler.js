const root = 'https://plus.fairfaxcounty.gov/CitizenAccess/Report/'
const args = {
  module: ['Building'],
  reportID: ['814'],
  reportType: ['LINK_REPORT_LIST'],
}
function iso(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Expected a date')
  return s
}
function date(s) {
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m) throw Error('Invalid PLUS date')
  return iso(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'))
}
function parse(text) {
  const csv = text.replace(/^\uFEFF/, '')
  const rows = []
  let field = '',
    row = [],
    quoted = false
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]
    if (c === '"') {
      if (quoted && csv[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n' || c === '\r')) {
      row.push(field)
      field = ''
      if (c !== ',') {
        if (row.length > 1 || row[0]) rows.push(row)
        row = []
        if (c === '\r' && csv[i + 1] === '\n') i++
      }
    } else field += c
  }
  if (quoted) throw Error('Incomplete CSV')
  if (field || row.length) rows.push([...row, field])
  const header = rows.shift()
  if (
    header?.join() !==
    'Record_ID,Record_Type,Current_Status,Current_Status_Date,Submitted_Date,Issue_Date,Project_Name,Job_Type,Job_Description,Full_Address,Owner,Owner_Address,Applicant_Name,Applicant_Address,Contractor,Contractor_Address,District,Parcel_Number'
  )
    throw Error('Unexpected Building Records Issued report')
  return rows.map((fields) => {
    if (fields.length !== header.length) throw Error('Invalid PLUS row')
    return Object.fromEntries(fields.map((v, i) => [header[i], v.trim()]))
  })
}
async function report(tools, month) {
  const form = root + 'ReportParameter.aspx'
  const query = async (url, options = {}) => {
    const r = await tools.http.request({
      method: 'GET',
      url,
      multiValueQueryString: args,
      ...options,
    })
    if (r.status !== 200)
      throw Error(
        'PLUS HTTP ' +
          r.status +
          ' ' +
          url +
          ' ' +
          (options.method || 'GET') +
          ' ' +
          String(r.headers.location || r.headers.Location || '')
            .split('?')[0]
            .slice(0, 80),
      )
    return r
  }
  const $ = tools.cheerio.load((await query(form)).text())
  const [year, m] = month.split('-')
  const fields = {
    __EVENTTARGET: 'btnSave',
    __EVENTARGUMENT: '',
    Dropdown_1633: 'Residential New',
    Dropdown_1634: year,
    Dropdown_1632: String(Number(m)),
  }
  for (const name of [
    'ACA_CS_FIELD',
    '__VIEWSTATE',
    '__VIEWSTATEGENERATOR',
    '__VIEWSTATEENCRYPTED',
  ]) {
    const el = $('input[name="' + name + '"]')
    if (!el.length) throw Error('Missing PLUS form')
    fields[name] = el.attr('value') || ''
  }
  const body = Object.entries(fields)
    .map(([k, v]) => k + '=' + encodeURIComponent(v))
    .join('&')
  const submit = await query(form, {
    method: 'POST',
    body,
    headers: {
      Referer:
        form + '?module=Building&reportID=814&reportType=LINK_REPORT_LIST',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
  })
  if (!submit.text().includes('ShowReport.aspx?module=Building&reportID=814'))
    throw Error('PLUS did not create the report')
  const response = await query(root + 'ShowReport.aspx')
  return { response, records: parse(response.text()) }
}
function key(r) {
  if (
    r.Record_Type !== 'Residential New' ||
    !/^BLDR-\d{4}-\d+$/.test(r.Record_ID)
  )
    throw Error('Unexpected residential permit')
  return { request_identifier: r.Record_ID, issued: date(r.Issue_Date) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || iso(from) > iso(to))
    throw Error('Dates only')
  const rows = []
  for (let month = from.slice(0, 7); month <= to.slice(0, 7); ) {
    const { records } = await report(tools, month)
    for (const r of records) {
      if (!r.Issue_Date) continue
      const k = key(r)
      if (k.issued.startsWith(month) && k.issued >= from && k.issued <= to)
        rows.push(k)
    }
    const next = new Date(month + '-01')
    next.setUTCMonth(next.getUTCMonth() + 1)
    month = next.toISOString().slice(0, 7)
  }
  if (new Set(rows.map((r) => r.request_identifier)).size !== rows.length)
    throw Error('Duplicate permit')
  return rows
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).sort().join() !== 'issued,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^BLDR-\d{4}-\d+$/.test(input.request_identifier)
  )
    throw Error('Expected unchanged permit row')
  const { response, records } = await report(
    tools,
    iso(input.issued).slice(0, 7),
  )
  const found = records.filter((r) => r.Record_ID === input.request_identifier)
  if (found.length !== 1 || key(found[0]).issued !== input.issued)
    throw Error('Unconfirmed PLUS row')
  await tools.capture.save('issued', response)
}
