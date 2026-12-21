const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const clean = v => text(v).toUpperCase()

function situs(line, city, zip, legal) {
  const m = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(clean(line))
  if (!m) throw Error('Expected a numbered property street')
  const [, number, pre, raw, unit] = m
  const suffix = / (ST|RD|DR|LN|AVE|BLVD|PL|TRL|CT|CV|WAY|CIR|TER|PKWY|LOOP|HWY|EXPY)$/.exec(raw)
  const name = suffix ? raw.slice(0, suffix.index) : raw
  const route = /^(?:FM|CR|PR|PRIVATE ROAD|SH|(?:BUS )?HWY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|UNLOCATED|NOT PROVIDED|NOT KNOWN|MULTIPLE|VARIOUS|MISSING|N[ .-]?A|T[ .-]?B[ .-]?D|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      /^9{5,}/.test(number) || !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APARTMENT|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw Error('Invalid or ambiguous situs')
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw Error('Unresolved property unit')
  return {
    country_code: 'US', county_name: 'Wise', state_code: 'TX', city_name: city || null,
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix ? suffix[1][0] + suffix[1].slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit || null,
  }
}


// The Decatur archive supplies submittal dates, not issue or completion dates.
const endpoint = 'https://services1.arcgis.com/PLOR6Lqgjdua9pO5/arcgis/rest/services/Building_Permits_NEW/FeatureServer/1/query'
const kinds = {
  'Mechanical - Residential': 'MechanicalHVAC', 'Mechanical - Commercial': 'MechanicalHVAC',
  'Plumbing - Residential': 'Plumbing', 'Plumbing - Commercial': 'Plumbing',
  'Electrical - Residential': 'Electrical', 'Electrical - Commercial': 'Electrical',
  'Pool - Commercial': 'PoolSpaInstallation', 'Pool - Residential': 'PoolSpaInstallation',
  'Residential - Solar': 'Solar', Roofing: 'Roofing', Fence: 'Fencing', Demolition: 'Demolition',
  'Residential - New': 'ResidentialConstruction', 'Commercial - New Build': 'CommercialConstruction',
  'Residential - Add-On/Remodel': 'ResidentialConstruction',
  'Commercial - Add-On/Remodel': 'CommercialConstruction',
  'Commercial - New Finish Out': 'CommercialConstruction',
  'Residential - Accessory Structure': 'ResidentialConstruction',
  'Commercial - Accessory Structure': 'CommercialConstruction',
  'Retaining Wall': 'GeneralBuilding',
}
function submitted(value) {
  const m = /^(\d\d)-(\d\d)-(\d\d), (?:[1-9]|1[012]):[0-5]\d[ap]m$/.exec(value)
  if (!m) throw Error('Missing permit submission')
  const day = '20' + m[3] + '-' + m[1] + '-' + m[2]
  if (new Date(day).toISOString().slice(0,10) !== day || day > '2025-12-29')
    throw Error('Invalid submission date')
  return day
}
function selector(row) {
  if (!Number.isSafeInteger(row.OBJECTID) || row.OBJECTID <= 0 || row.Status !== 'Issued' ||
      !Object.hasOwn(kinds, row.Record_Type) ||
      !/^[A-Z]+-\d{2}-\d+$/.test(row.Record__) ||
      row.Record__.split('-')[1] !== submitted(row.Submittal_Date).slice(2,4))
    throw Error('Invalid Decatur issued permit')
  return { object_id: String(row.OBJECTID), permit_number: row.Record__, submitted: row.Submittal_Date }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Unavailable or incomplete Decatur results')
  return data.features.map(x => x.attributes)
}
function query(id) {
  return { where: ['OBJECTID=' + id], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
function detail(data) {
  const [row,...extra] = rows(data)
  if (!row || extra.length) throw Error('Expected one permit')
  const key = selector(row)
  const m = /^(.+), DECATUR TX (76234)(?:-(\d{4}))?$/.exec(clean(row.Address))
  if (!m || (row.Parcel && !/^[A-Z0-9]{5}\.[A-Z0-9]{4}\.[A-Z0-9]{2}$/.test(row.Parcel)) ||
      !/^https:\/\/app\.govwell\.com\/record\/[a-f0-9-]{36}$/i.test(row.Record_URL))
    throw Error('Missing or ambiguous permit site or reference')
  const site = situs(m[1], 'DECATUR', m[2] + (m[3] ? '-' + m[3] : ''), '')
  if (!site.street_suffix_type && !site.route_number) throw Error('Unrecognized street or unit')
  return { row, key, site }
}

async function get(tools, multiValueQueryString) {
  const result = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString })
  if (result.status !== 200) throw Error('Decatur permits HTTP ' + result.status)
  return result
}

export async function list({ from, to, params, tools }) {
  const valid = d => typeof d === 'string' && /^20\d\d-\d\d-\d\d$/.test(d) &&
    new Date(d).toISOString().slice(0,10) === d
  if (!valid(from) || !valid(to) || from > to || Object.keys(params || {}).length)
    throw Error('Only submission dates are supported')
  const output = []
  const seen = new Set()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const day = new Date(t).toISOString().slice(0,10)
    if (day > '2025-12-29') break
    if (day !== from) await new Promise(resolve => setTimeout(resolve, 1500))
    const label = day.slice(5) + '-' + day.slice(2,4)
    const reply = await get(tools, {
      where: ["Status='Issued' AND Submittal_Date LIKE '" + label + ",%'"],
      outFields: ['OBJECTID,Record__,Record_Type,Status,Submittal_Date'],
      returnGeometry: ['false'], orderByFields: ['OBJECTID ASC'], f: ['json'],
    })
    for (const row of rows(reply.json())) {
      if (!Object.hasOwn(kinds, row.Record_Type)) continue
      const key = selector(row)
      if (submitted(key.submitted) !== day || seen.has(key.object_id)) throw Error('Wrong day or duplicate')
      seen.add(key.object_id)
      output.push(key)
    }
  }
  return output
}

export async function fetch({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).sort().join() !== 'object_id,permit_number,submitted' ||
      Object.keys(params || {}).length || typeof input.object_id !== 'string' || !/^[1-9]\d{0,9}$/.test(input.object_id) ||
      typeof input.permit_number !== 'string' || !/^[A-Z]+-\d{2}-\d+$/.test(input.permit_number))
    throw Error('Expected an unchanged Decatur list row')
  submitted(input.submitted)
  const reply = await get(tools, query(input.object_id))
  const { key } = detail(reply.json())
  if (Object.keys(key).some(k => key[k] !== input[k])) throw Error('Permit changed since listing')
  await tools.capture.save('permit', reply)
}
