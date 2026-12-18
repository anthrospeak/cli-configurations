const endpoint = 'https://gismaps.newbraunfels.gov/arcserverwa22/rest/services/MapServices/PermitSearch/MapServer/0/query'
const scope = "Permit_County = 'Guadalupe' AND Permit_Group = 'Building'"
const validNumber = id => typeof id === 'string' && /^[A-Z]+\d{2,4}-[A-Z0-9-]+$/.test(id)
const day = ms => new Date(ms).toISOString().slice(0, 10)
const text = s => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const query = (where, fields) => ({
  where: [scope + ' AND ' + where], outFields: [fields], returnGeometry: ['false'], f: ['json'],
})
const byNumber = id => query("CoNB_Permit_Number = '" + id + "'", '*')

function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Failed or truncated New Braunfels permit query')
  return data.features.map(({ attributes: a }) => {
    if (text(a.Permit_County) !== 'GUADALUPE' || text(a.Permit_Group) !== 'BUILDING' ||
        !validNumber(a.CoNB_Permit_Number) || typeof a.uniquePMT_ID !== 'string' || !/^[1-9]\d*$/.test(a.uniquePMT_ID) ||
        !Number.isSafeInteger(a.Permit_Issue_Date) || a.Permit_Issue_Date <= 0)
      throw Error('Unexpected county, group, permit identifier or issue date')
    return a
  })
}

// The map repeats permit attributes for each contractor, registration or applicant.
function checkPermit(rows, id) {
  const fields = ['Subd', 'DATASOURCE', 'uniquePMT_ID', 'Permit_Address', 'Permit_Issue_Date', 'Permit_Submit_Date',
    'Permit_Status', 'Permit_Status_Date', 'Permit_Type_Name', 'Permit_TYPE_DESC',
    'Permit_SUBTYPE_DESC', 'Permit_SubCategory_DESC', 'Permit_Classification', 'Permit_Label', 'GISAddrKey']
  if (!rows.length || rows.some(a => a.CoNB_Permit_Number !== id || fields.some(k => a[k] !== rows[0][k])))
    throw Error('Missing, conflicting or ambiguous New Braunfels permit')
  return rows[0]
}

const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder = /\b(?:UNDEFINED|RESTRICTED|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT KNOWN|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)|^N\s*\/?\s*A$/
const suffixes = {
  STREET: 'St', ROAD: 'Rd', LANE: 'Ln', DRIVE: 'Dr', AVENUE: 'Ave', BOULEVARD: 'Blvd',
  TERRACE: 'Ter', TRAIL: 'Trl', PARKWAY: 'Pkwy', COURT: 'Ct', CIRCLE: 'Cir', PLACE: 'Pl',
  COVE: 'Cv', CROSSING: 'Xing', HIGHWAY: 'Hwy', FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE) +#? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix = suffixes[last] || (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(last)
      ? last[0] + last.slice(1).toLowerCase() : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || (pre && !direction.test(pre)) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) || /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
      /^(?:GENERAL DELIVERY|P\.? ?O\.? ?BOX|PRIVATE ROAD UNKNOWN)\b|\b(?:ST|AVE|RD|DR|BLVD|LN|CT|PL|PKWY) \d+[A-Z]?$/.test(street) ||
      placeholder.test(street) || (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1]))))
    throw Error('Missing, placeholder or ambiguous address')
  return { street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: null }
}

function address(a) {
  // Only Permit_Address supplies situs. Contractor_Address is unrelated.
  const raw = text(a.Permit_Address).replace(/ \(((?:SUITE|STE|UNIT|APT) [A-Z0-9-]+)\)$/, ' $1')
  const match = /^([1-9]\d*[A-Z]?) (.+?)(?:, (\d{5})(?:-(\d{4}))?)?$/.exec(raw)
  if (!match || /^(?:00000|99999)$/.test(match[3])) throw Error('Missing or invalid permit address')
  return { ...streetParts(match[1], '', match[2]), country_code: 'US', state_code: 'TX', county_name: 'Guadalupe',
    city_name: null, postal_code: match[3] || null, plus_four_postal_code: match[4] || null }
}

async function request(tools, multiValueQueryString) {
  const response = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString })
  if (response.status !== 200) throw Error('New Braunfels permit HTTP ' + response.status)
  return { response, rows: records(response.json()) }
}

export async function list({ from, to, params, tools }) {
  const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && day(Date.parse(s)) === s
  if (Object.keys(params || {}).length || !validDate(from) || !validDate(to) || from > to)
    throw Error('List by issue dates only')
  const found = new Map()
  for (let date = from; date <= to;) {
    const next = day(Date.parse(date) + 86400000)
    const where = "Permit_Issue_Date >= DATE '" + date + "' AND Permit_Issue_Date < DATE '" + next + "'"
    const { rows } = await request(tools, query(where, 'CoNB_Permit_Number,uniquePMT_ID,Permit_Issue_Date,Permit_Group,Permit_County'))
    for (const a of rows) {
      const id = a.CoNB_Permit_Number
      const previous = found.get(id)
      if (day(a.Permit_Issue_Date) !== date || (previous &&
          (previous.uniquePMT_ID !== a.uniquePMT_ID || previous.Permit_Issue_Date !== a.Permit_Issue_Date)))
        throw Error('Conflicting permit number or date')
      found.set(id, a)
    }
    date = next
  }
  return [...found.keys()].sort().map(permit_number => ({ permit_number }))
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length || !input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'permit_number') || !validNumber(input.permit_number))
    throw Error('Expected only the listed permit_number')
  const { rows, response } = await request(tools, byNumber(input.permit_number))
  address(checkPermit(rows, input.permit_number))
  await tools.capture.save('permit', response)
}
