// Lake Property Appraiser working archive. Date-only fields are encoded at UTC midnight.
const url = 'https://gis.lakecountyfl.gov/lakegis/rest/services/PropertyAppraiser/PermitMap_Working/MapServer/1/query'
const fields = 'OBJECTID,Bld_Permit_Type,BpmtNumber,BpmttIssDate,BpmtCmpDate,BpmtDescpt,BRDescription,ParcelNumber'

function calendar(ms) {
  return Number.isSafeInteger(ms) && ms % 86400000 === 0 && ms >= Date.UTC(1900, 0, 1) && ms < Date.UTC(2100, 0, 1)
}

function site(row) {
  const issued = row.BpmttIssDate
  // January 1 is a mass carryover with prior-year permit numbers.
  if (!calendar(issued) || issued === Date.UTC(2021, 0, 1) ||
      (row.BpmtCmpDate !== null && (!calendar(row.BpmtCmpDate) || row.BpmtCmpDate < issued)) ||
      row.Bld_Permit_Type !== '0001' || row.BRDescription !== 'RESIDENTIAL BLDG (SFR, MH, MODULAR, TOWNHOME)' ||
      typeof row.BpmtNumber !== 'string' || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.BpmtNumber) ||
      !/[1-9]/.test(row.BpmtNumber) || typeof row.ParcelNumber !== 'string' ||
      !/^\d{6}[A-Z0-9]{12}$/.test(row.ParcelNumber) || /^0+$/.test(row.ParcelNumber) ||
      typeof row.BpmtDescpt !== 'string') return null

  // Only an explicit single-family residence followed by a complete street is sufficient.
  const text = row.BpmtDescpt.trim().toUpperCase().replace(/\s+/g, ' ')
  const match = /^SFR (?:\d+ ?SF )?(?:\d+BR\/\d+BA )?([1-9]\d{0,5}) ([A-Z][A-Z '-]*) ([A-Z]+)$/.exec(text)
  if (!match || /\b(?:UNKNOWN|UNASSIGNED|TBD|CANCELLED|REDACTED|NOTES|UNIT|APT|LOT|VACANT|NONE|ADDRESS|TEST)\b/.test(text))
    return null
  const suffix = 'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Pt Rd Sq St Ter Trl Way Path Run Cv Aly Bnd Xing Lndg Trce Pass Cres Rdg Gln Walk Vw Grv Holw Plz'
    .split(' ').find(s => s.toUpperCase() === match[3])
  if (!suffix) return null
  const tokens = match[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  if (tokens.some(t => dir.test(t))) return null
  return {
    street_number: match[1], street_name: tokens.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: null, unit_identifier: null, route_number: null,
    county_name: 'Lake', state_code: 'FL', country_code: 'US', city_name: null, postal_code: null, plus_four_postal_code: null,
  }
}

async function query(tools, where, options) {
  const reply = await tools.http.request({
    url, method: 'GET',
    multiValueQueryString: { f: ['json'], where: [where], returnGeometry: ['false'], ...options },
  })
  if (reply.status !== 200) throw Error('Lake permits HTTP ' + reply.status)
  const data = reply.json()
  if (!data || data.error) throw Error('Lake permits query failed')
  return { reply, data }
}

function day(value) {
  const ms = Date.parse(value)
  if (typeof value !== 'string' || !calendar(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    throw Error('Invalid issue date')
  return ms
}

export async function list({ from, to, params, tools }) {
  const start = day(from)
  const end = day(to) + 86400000
  if (start >= end || Object.keys(params ?? {}).length) throw Error('Use only inclusive issue dates')
  const next = new Date(end).toISOString().slice(0, 10)
  const where = "BpmttIssDate >= DATE '" + from + "' AND BpmttIssDate < DATE '" + next + "' AND Bld_Permit_Type = '0001'"
  const { data: { count } } = await query(tools, where, { returnCountOnly: ['true'] })
  if (!Number.isSafeInteger(count) || count < 0) throw Error('Missing residential permit count')
  const seen = new Set()
  const rows = []
  const permits = new Set()
  while (seen.size < count) {
    const { data } = await query(tools, where, {
      outFields: [fields], orderByFields: ['BpmttIssDate ASC,OBJECTID ASC'],
      resultOffset: [String(seen.size)], resultRecordCount: ['1000'],
    })
    if (!Array.isArray(data.features) || !data.features.length) throw Error('Incomplete Lake permit page')
    for (const { attributes: row } of data.features) {
      const id = row.OBJECTID
      if (!Number.isSafeInteger(id) || id < 1 || seen.has(id) || row.Bld_Permit_Type !== '0001' ||
          !calendar(row.BpmttIssDate) || row.BpmttIssDate < start || row.BpmttIssDate >= end)
        throw Error('Inconsistent Lake permit page')
      seen.add(id)
      if (!site(row)) continue
      const key = [row.ParcelNumber, row.BpmtNumber, row.BpmttIssDate].join('/')
      if (permits.has(key)) continue
      permits.add(key)
      rows.push({ request_identifier: String(id), parcel_id: row.ParcelNumber, permit_number: row.BpmtNumber, issued: row.BpmttIssDate })
    }
    if (seen.size > count || (seen.size === count && data.exceededTransferLimit)) throw Error('Lake permit count changed')
  }
  // The page checks above cover every raw feature. Report only distinct, fetchable SFR sites.
  tools.logger?.info?.('Lake residential permits ' + from + ' to ' + to + ': ' + count +
    ' features, ' + rows.length + ' eligible, ' + (count - rows.length) + ' duplicate or out of scope')
  return { rows, listed_count: rows.length, portal_total: rows.length, truncated: false }
}

export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier
  if (typeof id !== 'string' || !/^[1-9]\d{0,9}$/.test(id) || Object.keys(params ?? {}).length ||
      Object.keys(input).sort().join() !== 'issued,parcel_id,permit_number,request_identifier' ||
      typeof input.parcel_id !== 'string' || typeof input.permit_number !== 'string' || !calendar(input.issued))
    throw Error('Use an unchanged Lake permit list row')
  const { reply, data } = await query(tools, 'OBJECTID = ' + id, { outFields: [fields] })
  const row = data.features?.[0]?.attributes
  if (!Array.isArray(data.features) || data.features.length !== 1 || data.exceededTransferLimit ||
      row?.OBJECTID !== Number(id) || row.ParcelNumber !== input.parcel_id || row.BpmtNumber !== input.permit_number ||
      row.BpmttIssDate !== input.issued || !site(row) || Object.keys(row).some(key => !fields.split(',').includes(key)))
    throw Error('Missing or inconsistent Lake permit')
  await tools.capture.save('permit', reply)
}
