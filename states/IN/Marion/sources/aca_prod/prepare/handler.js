const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/INDY/Export2CSV.ashx'
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
  if (!m) throw Error('Missing case date')
  const value = [m[3], m[1], m[2]].join('-')
  if (new Date(value).toISOString().slice(0, 10) !== value) throw Error('Invalid date')
  return value
}
function parse(text) {
  const rows = []
  let quoted = false,
    row = [],
    field = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(field.trim())
      field = ''
      if (c === '\n') {
        rows.push(row)
        row = []
      }
    } else field += c
  }
  if (quoted) throw Error('Truncated permit export')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  const header = rows.shift()
  if (
    header?.join('|') !==
    'Date|Case Number|Case Type|Status|Address|Short Notes|'
  )
    throw Error('Unexpected Indy CSV header')
  return rows.map((fields) => {
    const [date, number, type, status, address, notes] = fields
    if (fields.length !== 7 || fields[6] || !number || !type) throw Error('Incomplete Indy row')
    return { number, status, type, date: iso(date), address, notes }
  })
}

// The export includes licenses, temporary applications, reviews and enforcement.
// Require both a permit number and a consistent, issued permit category.
function category(row) {
  if (!['Issued','Complete'].includes(row.status)) return
  const match = /^([A-Z]{3})\d{2}-\d{5}$/.exec(row.number)
  if (!match) return
  const categories = {
    ELE: [/^Electrical - /, 'Electrical'],
    HTG: [/^Heating & Cooling - /, 'MechanicalHVAC'],
    PLM: [/^Plumbing - /, 'Plumbing'],
    WRK: [/^Wrecking Permit-/, 'Demolition'],
    STR: [/^Structural - /, 'GeneralBuilding'],
    ROW: [/^Right of Way Permit-(Excavation|Use)$/, 'RightOfWayPermit'],
    DRV: [/^Driveway Permit-/, 'DrivewayPermit'],
    ILP: [/^Improvement Location Permit-/, 'SiteDevelopment'],
    FLD: [/^Flood Permit-/, null],
    SGN: [/^Sign Permit-/, null],
    DRN: [/^Drainage Permit-/, null],
  }
  const rule = categories[match[1]]
  if (rule && rule[0].test(row.type)) return rule[1]
}
function site(value) {
  const m = /^([1-9]\d*[A-Z]?) (?:(N|S|W|E|NE|NW|SE|SW) )?([A-Z0-9 .'\-]+?) (ST|AVE|AV|WAY|BLVD|TER|TRL|CIR|RD|DR|CT|LN|PL|PKWY|PIKE|HWY)(?: (N|S|W|E|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?, ([A-Z .'-]+) IN (4[67]\d{3})(?:-(\d{4}))?(?: UNITED STATES)?$/.exec(value.trim().toUpperCase().replace(/\s+/g,' '))
  if (!m || [m[3],m[6],m[7]].some(v=>v && /\b(?:TBD|NONE|NA|NULL|UNKNOWN|UNASSIGNED|EXEMPT|NO ADDRESS|VACANT|REDACTED|APT|STE|SUITE|UNIT)\b|^0+$/.test(v)))
    throw Error('Missing or ambiguous Indy work address')
  const suffix=m[4]==='AV'?'AVE':m[4]
  return {
    street_number:m[1],street_pre_directional_text:m[2]||null,street_name:m[3],
    street_suffix_type:suffix[0]+suffix.slice(1).toLowerCase(),street_post_directional_text:m[5]||null,
    unit_identifier:m[6]||null,route_number:null,city_name:m[7],state_code:'IN',
    postal_code:m[8],plus_four_postal_code:m[9]||null,country_code:'US'
  }
}
function verified(text,date) {
  const rows=parse(text)
  if (!rows.length || rows.some(row=>row.date!==date) || new Set(rows.map(r=>r.number)).size!==rows.length)
    throw Error('Inconsistent case dates or duplicate case numbers')
  return rows
}
const url = origin + '/INDY/Cap/CapHome.aspx?module=Permits&TabName=Permits'
const main = 'ctl00$PlaceHolderMain$'
const field = main + 'generalSearchForm$txtGS'
async function submit(tools, $, event, values = {}) {
  const form = {}
  $('input[name]').each((_, el) => {
    const item = $(el)
    if (!/^(button|submit|image|checkbox|radio)$/i.test(item.attr('type')))
      form[item.attr('name')] = item.val() || ''
  })
  $('select[name]').each((_, el) => {
    form[$(el).attr('name')] = $(el).val() || ''
  })
  if (!form.ACA_CS_FIELD || !form.__VIEWSTATE) throw Error('Indy form unavailable')
  Object.assign(form, values, { __EVENTTARGET: main + event, __EVENTARGUMENT: '' })
  const res = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', Referer: url, Origin: origin },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (res.status !== 200) throw Error('Indy form HTTP ' + res.status)
  return tools.cheerio.load(res.text())
}
async function search(tools, date) {
  const home = await tools.http.get(url)
  if (home.status !== 200) throw Error('Indy HTTP ' + home.status)
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const $ = await submit(tools, tools.cheerio.load(home.text()), 'btnNewSearch', {
    [field + 'StartDate']: day,
    [field + 'EndDate']: day,
    [field + 'PermitNumber']: '',
  })
  const table = $('body').text().replace(/\s+/g, ' ')
  if (table.includes('Your search returned no results. Please modify your search criteria')) return { rows: [] }
  const count = table.match(/Showing 1-\d+ of (\d+)(\+?)/i)
  if (!count || !$('[id$="top4btnExport"]').length) throw Error('No confirmed permit results')
  // WebForms postbacks contain session state. Capture only the complete public CSV download.
  await submit(tools, $, 'dgvPermitList$gdvPermitList$gdvPermitListtop4btnExport')
  const now = new Date()
  const res = await tools.http.request({
    url: exportUrl + '?flag=' + now.getSeconds() + now.getMinutes(),
    headers: { Referer: url },
  })
  if (res.status !== 200 || res.type !== 'text/csv') throw Error('Indy export unavailable')
  const rows = verified(res.text(),date)
  // The grid changes to "150+" on busy days. The CSV still includes the
  // records beyond the truncated grid. Check exact totals when provided.
  if (count[2] ? rows.length<=Number(count[1]) : rows.length!==Number(count[1]))
    throw Error('Truncated or conflicting permit export')
  return { rows, res }
}
function validDate(date) {
  return typeof date==='string' && /^\d{4}-\d\d-\d\d$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date
}
export async function list({from,to,tools,params}) {
  if (!validDate(from) || !validDate(to) || from>to || Object.keys(params||{}).length)
    throw Error('Expected only an inclusive date range')
  const rows=[]
  let total=0
  for (let time=Date.parse(from); time<=Date.parse(to); time+=86400000) {
    const result=await search(tools,new Date(time).toISOString().slice(0,10))
    total+=result.rows.length
    for (const row of result.rows) {
      if (category(row)===undefined) continue
      rows.push({request_identifier:row.number,case_date:row.date})
    }
  }
  return {rows,portal_total:total,listed_count:rows.length}
}
export async function fetch({input,tools,params}) {
  if (!input || Object.keys(input).sort().join()!=='case_date,request_identifier' ||
      Object.keys(params||{}).length || !validDate(input.case_date) ||
      typeof input.request_identifier!=='string' || !/^[A-Z]{3}\d{2}-\d{5}$/.test(input.request_identifier))
    throw Error('Expected the unchanged permit list row')
  const {rows,res}=await search(tools,input.case_date)
  const selected=rows.find(row=>row.number===input.request_identifier)
  if (!selected || category(selected)===undefined) throw Error('Missing or conflicting issued permit')
  site(selected.address)
  await tools.capture.save('permit',res)
}
