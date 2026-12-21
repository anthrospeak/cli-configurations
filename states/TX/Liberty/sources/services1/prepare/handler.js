// H-GAC's permitted on-site sewage facility point layer. Permit numbers are
// local to the issuing agent. Bind the row ID, permit number and date together.
const endpoint = 'https://services1.arcgis.com/Z6SBWLWGRRejblAA/arcgis/rest/services/SAB_and_OSSFs_WFL1/FeatureServer/3/query'
const scope = "County='LIBERTY'"
const text = v => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()

function issueDate(value) {
  const m = typeof value === 'string' && /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!m) throw Error('Expected a full permit date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (!(iso > '1900-01-01' && Date.parse(iso) <= Date.now() && new Date(iso).toISOString().slice(0, 10) === iso))
    throw Error('Invalid permit date')
  return iso
}

function key(row) {
  const id = row.OBJECTID
  const number = row.Permit_Number
  const date = issueDate(row.Permit_Date)
  if (row.County !== 'LIBERTY' || text(row.Authorized_Agent) !== 'LIBERTY COUNTY' || !Number.isSafeInteger(id) || id < 1 ||
      typeof number !== 'string' || !/^[A-Z0-9][A-Z0-9 ./-]*$/i.test(number) || !/[1-9]/.test(number) ||
      (text(row.Permit_Year) && text(row.Permit_Year) !== date.slice(0, 4)))
    throw Error('Missing or conflicting Liberty permit identity')
  return { object_id: String(id), permit_number: number, permit_date: row.Permit_Date }
}

function query(id) {
  return { where: [scope + ' AND OBJECTID=' + id], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] }
}

function records(data) {
  if (data.error || !Array.isArray(data.features) || data.exceededTransferLimit)
    throw Error('Unavailable or truncated OSSF permit results')
  return data.features.map(f => f.attributes)
}

function address(row) {
  // Earlier Liberty submittals put the entire road in Street_Number_Sfx.
  // Require both printed labels to corroborate this layout.
  const extra = text(row.Street_Number_Sfx)
  const shifted = !text(row.Street_Name) && /^(?:CR|FM|HWY|COUNTY ROAD) \d+[A-Z]?$/.test(extra)
  if (shifted && (!text(row.Full_Address) || !text(row.Full_Address_Unit_Number))) throw Error('Missing road labels')
  const number = text(row.Street_Number) + (shifted ? '' : extra)
  const direction = value => {
    const d = text(value).replace(/\.$/, '')
    return ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[d] || d
  }
  const pre = direction(row.Street_Pfx)
  const post = direction(row.Street_Sfx)
  const raw = shifted ? extra : text(row.Street_Name)
  const kind = text(row.Street_Type)
  const city = text(row.City)
  const state = text(row.State)
  const zip = text(row.Zip_Code)
  // Some vintages repeat the five-digit ZIP in the extension column.
  const plus = text(row.Zip_Plus4) === zip ? '' : text(row.Zip_Plus4)
  const unitText = text(row.Unit_Num)
  const unit = unitText.replace(/^(?:#\s*|(?:APT|STE|SUITE|UNIT) #?)/, '')
  const types = /(?:^| )(RD|ST|AVE|TRCE|LN|CIR|BLVD|TRL|DR|HWY|CT|PL|WAY|LOOP|PKWY|CV|TER|BND)$/
  const embedded = types.exec(raw)
  const street = embedded ? raw.slice(0, embedded.index) : raw
  const suffix = kind || embedded?.[1]
  const placeholder = /\b(?:NONE|TBD|UNK|NA|N A|UNKNOWN|UNDISCLOSED|UNASSIGNED|UNNAMED|UNAVAILABLE|PENDING|INVALID|NULL|VACANT|REDACTED|CONFIDENTIAL|NO (?:ADDRESS|SITUS|NAME)|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|UNIT|STE|SUITE|APT|BLDG|LOT|P\.?O\.? BOX)\b/.test(street) ||
      [city, street, unit].some(v => placeholder.test(v)) ||
      [pre, post].some(v => v && !/^(?:[NS][EW]?|[EW])$/.test(v)) ||
      (kind && (!types.test(kind) || kind.includes(' ') || (embedded && kind !== embedded[1]))) ||
      (unitText && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit))) ||
      !/^[A-Z][A-Z '-]*$/.test(city) || !/^(?:TX|TEXAS)$/.test(state) ||
      (zip && !/^7\d{4}$/.test(zip)) || (plus && (!zip || !/^\d{4}$/.test(plus))))
    throw Error('Missing, placeholder or ambiguous OSSF site')
  // The source prints Unit_Num after the house number in the second label.
  // Check both published labels, including street, city and any ZIP.
  const normalize = s => text(s.replace(/,/g, ' ').replace(/\b(N|E|S|W|RD)\.(?= |$)/gi, '$1').replace(/\bTEXAS\b/gi, 'TX'))
  for (const [field, tag] of [['Full_Address', ''], ['Full_Address_Unit_Number', unitText]]) {
    const label = normalize(text(row[field]))
    const line = text([number, tag, pre, raw, post, kind].join(' '))
    const full = line + ' ' + city + ' TX'
    const formats = [line, full]
    if (zip) formats.push(full + ' ' + zip)
    if (plus) formats.push(full + ' ' + zip + '-' + plus)
    if (label && !formats.includes(label)) throw Error('Conflicting OSSF site label or unit')
  }
  const route = /^(?:RD|CR|COUNTY ROAD|FM|SH|STATE HIGHWAY|HWY) (\d+[A-Z]?)(?: |$)/.exec(street)
  return { country_code: 'US', state_code: 'TX', county_name: 'Liberty', city_name: city,
    street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null, route_number: route?.[1] || null,
    unit_identifier: unit || null, postal_code: zip || null, plus_four_postal_code: plus || null }
}

function permit(data) {
  const rows = records(data)
  if (rows.length !== 1) throw Error('Expected one OSSF permit')
  const row = rows[0]
  return { row, selector: key(row), site: address(row) }
}

async function get(tools, multiValueQueryString) {
  const result = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString })
  if (result.status !== 200) throw Error('H-GAC permits HTTP ' + result.status)
  return result
}

export async function list({ from, to, params, tools }) {
  const valid = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && new Date(d).toISOString().slice(0, 10) === d
  if (!valid(from) || !valid(to) || from > to || Object.keys(params || {}).length)
    throw Error('Expected a permit date range only')
  const output = []
  const seen = new Set()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    if (t > Date.parse(from)) await new Promise(resolve => setTimeout(resolve, 1200))
    const day = new Date(t).toISOString().slice(0, 10)
    const [y, m, d] = day.split('-')
    const dates = new Set()
    for (const month of [m, Number(m)]) for (const date of [d, Number(d)]) dates.add("'" + month + '/' + date + '/' + y + "'")
    const result = await get(tools, { where: [scope + ' AND Permit_Date IN (' + [...dates].join(',') + ')'],
      outFields: ['OBJECTID,County,Authorized_Agent,Permit_Number,Permit_Date,Permit_Year'], returnGeometry: ['false'],
      orderByFields: ['OBJECTID ASC'], f: ['json'] })
    for (const row of records(result.json())) {
      const selector = key(row)
      if (issueDate(row.Permit_Date) !== day || seen.has(selector.object_id))
        throw Error('Unexpected day or duplicate OSSF row')
      seen.add(selector.object_id)
      output.push(selector)
    }
  }
  return output
}

export async function fetch({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).sort().join(',') !== 'object_id,permit_date,permit_number' ||
      typeof input.object_id !== 'string' || !/^[1-9]\d{0,9}$/.test(input.object_id) ||
      typeof input.permit_number !== 'string' || !input.permit_number || Object.keys(params || {}).length)
    throw Error('Expected an unchanged H-GAC list row')
  issueDate(input.permit_date)
  const reply = await get(tools, query(input.object_id))
  const { selector } = permit(reply.json())
  if (Object.keys(selector).some(k => selector[k] !== input[k])) throw Error('Permit changed since listing')
  await tools.capture.save('permit', reply)
}
