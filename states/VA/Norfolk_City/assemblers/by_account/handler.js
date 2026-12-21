const views = {
  sites: 'ere7-kake',
  fy19: 'th3n-jr9u',
  fy20: 'pdf2-gh9c',
  fy21: '8bfx-a5g8',
  fy22: '7tu9-2ytx',
  fy23: 'yvpm-8aid',
  fy24: '9gmp-9x4c',
  fy25: 'g7sg-tivf',
  fy26: 'm5ya-5grb',
  fy27: 'qva7-tzrf',
}
// Norfolk Open Data. The FY20 and FY27 columns are numeric in Socrata.
// Keep the exact string in the request. Never coerce the account to a number.
const valid = (id) => typeof id === 'string' && /^\d{8}$/.test(id) && id !== '00000000'
function projection(n) {
  if (n === 'sites')
    return 'tax_account_number,gpin,full_address,address_status,house_number,predirectional,pretype,street_name,street_type,suffix_direction,parcel_centroid_latitude,parcel_centroid_longitude'
  const history =
    'parcel_id,lrsn,gpin,extension,effective_year,current_land_value,current_improvement_value,current_total_value,transfer_date,document_number'
  return n === 'fy27'
    ? history +
        ',legal_description,property_street_number,property_street_number_suffix,property_street_direction,property_street_name,property_street_type,property_street_suffix,unit_number,property_city,property_zip,acreage,land_square_footage,property_class_description,property_use,residential_finished_living,commercial_building_area,improvement_year_built'
    : history
}
const accountField = (n) => (n === 'sites' ? 'tax_account_number' : 'parcel_id')
function request(n, id) {
  return {
    method: 'GET',
    url: 'https://data.norfolk.gov/resource/' + views[n] + '.json',
    multiValueQueryString: { [accountField(n)]: [id], $select: [projection(n)], $limit: ['100'] },
  }
}
function validRows(n, id, rows) {
  if (
    !valid(id) ||
    !Array.isArray(rows) ||
    rows.length >= 100 ||
    (n === 'sites' && rows.length !== 1) ||
    (n === 'fy27' && !rows.length)
  )
    return false
  const expected = ['fy20', 'fy27'].includes(n) ? id.replace(/^0+/, '') : id
  const fields = projection(n).split(',')
  return rows.every(
    (r) =>
      r?.[accountField(n)] === expected &&
      Object.entries(r).every(([k, v]) => fields.includes(k) && typeof v === 'string') &&
      /^\d+$/.test(r.gpin || '') &&
      (n === 'sites' || /^\d+$/.test(r.lrsn || '')),
  )
}
function same(actual, expected) {
  const q = actual?.multiValueQueryString,
    e = expected.multiValueQueryString
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).sort().join() === 'method,multiValueQueryString,url' &&
    q &&
    Object.keys(q).length === Object.keys(e).length &&
    Object.keys(e).every((k) => JSON.stringify(q[k]) === JSON.stringify(e[k]))
  )
}
class Invalid extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function check(ok, code) {
  if (!ok) throw new Invalid(code)
}
const selected = (dataset) => (dataset === 'parcel' ? ['sites', 'fy27'] : Object.keys(views))
function calendar(v) {
  const day = v?.slice(0, 10)
  return /^\d{4}-\d\d-\d\dT00:00:00.000$/.test(v) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
    ? day
    : null
}
// The historical tables repeat parcel-level values for each building.
// Never add the repeated assessments or count a repeated transfer twice.
function verify(data) {
  const site = data.sites[0],
    p = data.fy27[0]
  for (const [name, rows] of Object.entries(data)) {
    if (name === 'sites') continue
    const extensions = new Set()
    for (const r of rows) {
      check(
        !/^0+$/.test(r.gpin) && !/^0+$/.test(r.lrsn) && r.gpin === site.gpin && r.lrsn === p.lrsn,
        'PARCEL_CONFLICT',
      )
      check(
        rows.length === 1 || (r.extension?.trim() && !extensions.has(r.extension.trim())),
        'AMBIGUOUS_BUILDING',
      )
      extensions.add(r.extension?.trim())
    }
  }
}
function transfers(data) {
  const events = new Map(),
    documents = new Map()
  for (const name of Object.keys(views).slice(1)) {
    const rows = data[name]
    for (const [index, r] of rows.entries()) {
      const doc = r.document_number?.trim()
      if (!r.transfer_date) {
        check(!doc, 'MISSING_TRANSFER_DATE')
        continue
      }
      const day = calendar(r.transfer_date)
      check(
        day &&
          day > '1800-01-01' &&
          day <= new Date().toISOString().slice(0, 10) &&
          !['1900-01-01', '1970-01-01', '1899-12-30'].includes(day),
        'INVALID_TRANSFER_DATE',
      )
      if (doc) {
        check(!documents.has(doc) || documents.get(doc) === day, 'CONFLICTING_DOCUMENT_DATES')
        documents.set(doc, day)
      }
      const event = events.get(day)
      check(!event?.doc || !doc || event.doc === doc, 'CONFLICTING_TRANSFER_DOCUMENTS')
      if (!event || doc || !event.doc) events.set(day, { day, doc, name, index })
    }
  }
  return [...events.values()].sort((a, b) => a.day.localeCompare(b.day))
}
// Join only on the exact eight-character request. The address table supplies
// its full text spelling. Require GPIN and land record consistency as well.
export async function assemble({ dataset, sources, tools, emit }) {
  const names = selected(dataset.id),
    accounts = new Map()
  for (const n of names) {
    for (const input of sources[n]) {
      const [c] = input.captures,
        id = c?.request?.multiValueQueryString?.[accountField(n)]?.[0]
      check(
        valid(id) &&
          input.captures.length === 1 &&
          c.name === n &&
          same(c.request, request(n, id)) &&
          (!input.source_http_request || same(input.source_http_request, request(n, id))) &&
          (input.request_identifier == null || input.request_identifier === id) &&
          (input.parcel == null || input.parcel.parcel_identifier === id),
        'INVALID_ACCOUNT_REQUEST',
      )
      const rows = JSON.parse(tools.readText(c))
      check(validRows(n, id, rows), 'INVALID_ACCOUNT_ROWS')
      if (!accounts.has(id)) accounts.set(id, { data: {}, sources: {} })
      const record = accounts.get(id)
      check(!record.sources[n], 'DUPLICATE_ACCOUNT')
      record.sources[n] = c
      record.data[n] = rows
    }
  }
  for (const [id, { data, sources: captures }] of accounts) {
    check(
      names.every((n) => captures[n]),
      'MISSING_SOURCE',
    )
    verify(data)
    // One sales_history relationship per packed record.
    const sales = dataset.id === 'events' ? transfers(data) : []
    for (const record_key of sales.length ? sales.map((e) => id + '_' + e.day) : [id]) {
      await emit({
        record_key,
        parcel: { parcel_identifier: id },
        captures: names.map((name) => ({ name, from: captures[name] })),
      })
    }
  }
}
