// Florida Department of Environmental Protection, Bureau of Beaches and Coastal Systems.
// The CCCL layer stores calendar dates as UTC midnight. OBJECTID changes on reload.
const url = 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/COASTAL_ENV_PERM/MapServer/1/query'
const fields = 'PERM_TYPE_ID,PERMIT_NUM,STATUS,ISSUE_DATE,EXPIRE_DATE,DESCRIPTION_1,FIRST_LOCATION'
const scope = "PERM_TYPE_ID = 'CCCL' AND STATUS IN ('Issued','Closed')"
const number = /^PI\d{6}(?: [A-Z0-9]+)*$/
const dateOnly = ms => Number.isSafeInteger(ms) && ms >= Date.UTC(1970, 0) && ms < Date.UTC(2100, 0) && ms % 86400000 === 0
const lookup = id => scope + " AND PERMIT_NUM = '" + id + "'"

// Exclude events, beach cleaning, ambiguous/truncated descriptions and non-structural activities.
function category(text) {
  switch (text?.trim()) {
    case 'Bulkhead or Seawall': case 'Sandbag Structure': case 'Pier':
    case 'Walls - Sand Retaining': case 'Revetment or Toe Scour Protect':
    case 'Breakwater or Jetty': case 'Groin': case 'Return Wall':
    case 'Dune Construction or Reconstru': return 'DockAndShore'
    case 'Single Family Dwelling': case 'Multi-Family Dwelling': return 'ResidentialConstruction'
    case 'Garage': case 'Bathhouse or Cabana': case 'Storage Facilities':
    case 'Decks not attached, Gazebos, P': case 'Decks, Porches, and Balconies':
    case 'Elevator Shaft': return 'GeneralBuilding'
    case 'Swimming Pool': case 'Spas, Hot Tubs and other small': return 'PoolSpaInstallation'
    case 'Fences and Railings - Privacy,': case 'Fences - Sand Collecting': return 'Fencing'
    case 'Demolition': return 'Demolition'
    case 'Paved Area more than 144 Squar': case 'Paved Area 144 Sq Ft Or Less':
    case 'Walkways, Boardwalks And/Or St': case 'Ramps': case 'Grading':
    case 'Excavation': case 'Parking Area - Unpaved': return 'SiteDevelopment'
    default: return null
  }
}

function address(raw) {
  if (typeof raw !== 'string') return null
  const line = raw.toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const match = /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+), *([A-Z ]+?)(?:,? FL)?(?:,? (33\d{3}))?$/.exec(line)
  if (!match) return null
  const city = match[3].replace(/ BCH$/, ' BEACH').replace(/^ST\.?P/, 'ST P').replace(/^N REDINGTON /, 'NORTH REDINGTON ')
  if (!/^(?:INDIAN ROCKS BEACH|INDIAN SHORES|BELLEAIR BEACH|BELLEAIR SHORES?|CLEARWATER(?: BEACH)?|DUNEDIN|MADEIRA BEACH|(?:NORTH )?REDINGTON BEACH|REDINGTON SHORES?|ST PETE BEACH|ST PETERSBURG(?: BEACH)?|TARPON SPRINGS|TREASURE ISLAND)$/.test(city)) return null
  const parts = match[2].trim().split(' ')
  const dir = { NORTH:'N', SOUTH:'S', EAST:'E', WEST:'W', N:'N', S:'S', E:'E', W:'W', NE:'NE', NW:'NW', SE:'SE', SW:'SW' }
  const suffixes = { AVENUE:'Ave', AVE:'Ave', BOULEVARD:'Blvd', BLVD:'Blvd', DRIVE:'Dr', DR:'Dr',
    LANE:'Ln', LN:'Ln', PLAZA:'Plz', POINT:'Pt', PT:'Pt', ROAD:'Rd', RD:'Rd', STREET:'St', ST:'St',
    TRAIL:'Trl', TRL:'Trl', WAY:'Way' }
  const post = dir[parts.at(-1)] ? dir[parts.pop()] : null
  const suffix = suffixes[parts.pop()]
  const pre = parts.length > 1 && dir[parts[0]] ? dir[parts.shift()] : null
  const street = parts.join(' ')
  if (!suffix || !/^(?:[A-Z][A-Z '-]*|\d+(?:ST|ND|RD|TH))$/.test(street) ||
      /\b(?:AND|OR|UNKNOWN|UNASSIGNED|VACANT|NONE|TEST|EXEMPT|REDACTED|UNIT|APT)\b/.test(street)) return null
  return {
    country_code: 'US', state_code: 'FL', county_name: 'Pinellas', city_name: city,
    postal_code: match[4] || null, plus_four_postal_code: null, street_number: match[1],
    street_pre_directional_text: pre, street_name: street, street_suffix_type: suffix,
    street_post_directional_text: post, unit_identifier: null, route_number: null,
  }
}

function day(value) {
  const ms = Date.parse(value)
  if (typeof value !== 'string' || !dateOnly(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    throw Error('Expected a calendar date')
  return ms
}

async function query(tools, where, options) {
  const reply = await tools.http.request({
    method: 'GET', url,
    multiValueQueryString: { f: ['json'], returnGeometry: ['false'], where: [where], ...options },
  })
  if (reply.status !== 200) throw Error('DEP HTTP ' + reply.status)
  const data = reply.json()
  if (!data || data.error) throw Error('DEP permit query failed')
  return { reply, data }
}

export async function list({ from, to, tools, params }) {
  const start = day(from)
  const end = day(to) + 86400000
  if (start >= end || Object.keys(params ?? {}).length) throw Error('Use only inclusive issue dates')
  const next = new Date(end).toISOString().slice(0, 10)
  const where = scope + " AND PERMIT_NUM LIKE 'PI%' AND ISSUE_DATE >= DATE '" + from + "' AND ISSUE_DATE < DATE '" + next + "'"
  const { data: { count } } = await query(tools, where, { returnCountOnly: ['true'] })
  if (!Number.isSafeInteger(count) || count < 0) throw Error('Missing permit count')
  const seen = new Set()
  const permits = new Map()
  const rows = []
  for (let offset = 0; offset < count; offset += 500) {
    const { data } = await query(tools, where, {
      outFields: ['OBJECTID,' + fields], orderByFields: ['ISSUE_DATE ASC,OBJECTID ASC'],
      resultOffset: [String(offset)], resultRecordCount: ['500'],
    })
    if (!Array.isArray(data.features) || data.features.length !== Math.min(500, count - offset) ||
        (offset + data.features.length === count && data.exceededTransferLimit))
      throw Error('Incomplete permit page')
    for (const feature of data.features) {
      const { OBJECTID: oid, ...row } = feature.attributes
      const id = row.PERMIT_NUM
      if (!Number.isSafeInteger(oid) || seen.has(oid) || typeof id !== 'string' || !number.test(id) ||
          row.PERM_TYPE_ID !== 'CCCL' || !['Closed','Issued'].includes(row.STATUS) ||
          !dateOnly(row.ISSUE_DATE) || row.ISSUE_DATE < start || row.ISSUE_DATE >= end)
        throw Error('Inconsistent permit listing')
      seen.add(oid)
      // Several map features can refer to one permit.
      const signature = JSON.stringify(row)
      if (permits.has(id)) {
        if (permits.get(id) !== signature) throw Error('Conflicting permit records')
        continue
      }
      permits.set(id, signature)
      if (category(row.DESCRIPTION_1) && address(row.FIRST_LOCATION))
        rows.push({ request_identifier: id, issued: row.ISSUE_DATE })
    }
  }
  tools.logger?.info?.('CCCL features ' + count + ', distinct permits ' + permits.size +
    ', supported works with one street address ' + rows.length)
  return { rows, portal_total: rows.length, listed_count: rows.length, truncated: false }
}

export async function fetch({ input, tools, params }) {
  const id = input?.request_identifier
  if (Object.keys(params ?? {}).length || Object.keys(input ?? {}).sort().join() !== 'issued,request_identifier' ||
      typeof id !== 'string' || !number.test(id) || !dateOnly(input.issued))
    throw Error('Expected a Pinellas CCCL permit list row')
  const { reply, data } = await query(tools, lookup(id), { outFields: [fields] })
  const row = data.features?.[0]?.attributes
  if (data.exceededTransferLimit || !Array.isArray(data.features) || !row || row.PERMIT_NUM !== id ||
      row.ISSUE_DATE !== input.issued || row.PERM_TYPE_ID !== 'CCCL' || !['Closed','Issued'].includes(row.STATUS) ||
      !category(row.DESCRIPTION_1) || !address(row.FIRST_LOCATION) ||
      Object.keys(row).sort().join() !== fields.split(',').sort().join() ||
      data.features.some(item => JSON.stringify(item.attributes) !== JSON.stringify(row)))
    throw Error('Missing or conflicting permit record')
  await tools.capture.save('permit', reply)
}
