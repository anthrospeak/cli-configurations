// Report sections from ca-solano.publicaccessnow.com for a single parcel.
const reports = {
  t: (() => {
const clean = v => String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const invalid = /\b(?:UNASSIGNED|UNNAMED|UNKNOWN|UNK|NOT AVAILABLE|NOT ASSIGNED|NULL|NONE|N A|NA|VARIOUS|MULTIPLE|VACANT|TBA|TBD|TEST|UNAVAILABLE|INVALID|REDACTED|WITHHELD|PLACEHOLDER|NO (?:SITUS|ADDRESS|STREET)|BOX|X{2,})\b/
const suffix = {
  AVENUE:'Ave', BOULEVARD:'Blvd', STREET:'St', DRIVE:'Dr', ROAD:'Rd', HIGHWAY:'Hwy',
  COURT:'Ct', WAY:'Way', PLACE:'Pl', LANE:'Ln', CIRCLE:'Cir', TERRACE:'Ter',
  TRAIL:'Trl', PARKWAY:'Pkwy', ALLEY:'Aly', COVE:'Cv', LOOP:'Loop', SQUARE:'Sq',
  ROW:'Row', PASS:'Pass', RUN:'Run', PLAZA:'Plz', PARK:'Park', PATH:'Path',
  WALK:'Walk', GROVE:'Grv', RIDGE:'Rdg', BEND:'Bnd', POINT:'Pt', COMMON:'Cmn',
}
const direction = { EAST:'E', WEST:'W', NORTH:'N', SOUTH:'S' }
function unit(text) {
  if (!text) return null
  const m = /^(?:UNIT|APT|STE|SUITE|SPACE|#) *(?:SUITE )?([A-Z\d]+(?:-[A-Z\d]+)*)$/.exec(text)
  if (!m || invalid.test(m[1]) || /^0+$|^(?:UNIT|APT|STE|SUITE|SPACE|BLDG)$/.test(m[1]))
    throw Error('Missing or ambiguous unit')
  return m[1]
}
function site(line, city, zip, secondary = '') {
  const m = /^([1-9]\d{0,5}) ([A-Z\d][A-Z\d '.-]*?) ([A-Z]+)(?: ((?:UNIT|APT|STE|SUITE|SPACE|#).*))?$/.exec(line)
  if (!m || /^9{5,}$/.test(m[1]) || invalid.test(line) || invalid.test(city) ||
      !/^[A-Z][A-Z '-]+$/.test(city) || !suffix[m[3]] || !/[A-Z]/.test(m[2]) ||
      /\b(?:UNIT|APT|STE|SUITE|SPACE|BLDG|LOT|PMB)\b/.test(m[2]))
    throw Error('Invalid or incomplete property address')
  const inline = unit(m[4]), extra = unit(secondary)
  if (inline && extra && inline !== extra) throw Error('Conflicting site units')
  const parts = m[2].split(' ')
  const pre = parts.length > 1 && direction[parts[0]] ? direction[parts.shift()] : null
  const street = parts.join(' ')
  if (/\b(?:E|N|NE|NW|S|SE|SW|W)\b/.test(street)) throw Error('Ambiguous street direction')
  return {
    street_number:m[1], street_name:street, street_suffix_type:suffix[m[3]],
    street_pre_directional_text:pre, street_post_directional_text:null,
    unit_identifier:inline || extra, route_number:null, city_name:city,
    county_name:'Solano', state_code:'CA', country_code:'US',
    postal_code:zip, plus_four_postal_code:null,
  }
}
const origin = 'https://ca-solano.publicaccessnow.com'
const valid = id => typeof id === 'string' && /^(?!0{10}$)\d{10}$/.test(id)
const endpoints = {
  summary: ['/API/AccountSummary/AccountSummary/GetData','472'],
  values: ['/API/DataDisplay/DataSources/GetData','473'],
}
function requestFor(name, id) {
  const [path, moduleId] = endpoints[name]
  return {
    url:origin + path, method:'GET', headers:{ModuleId:moduleId, TabId:'39'},
    multiValueQueryString:name === 'summary' ? {p:[id]} : {p:[id], itemsPerPage:['500'], page:['1']},
  }
}
function summary(data, id) {
  const fields = {}
  for (const group of data.summaryData) for (const c of group.columnData) {
    const name = c.name.text, value = c.value.text
    if (Object.hasOwn(fields,name)) throw Error('Ambiguous property summary')
    fields[name] = value
  }
  if (!valid(id) || fields.APN !== id) throw Error('Assessor APN mismatch')
  const m = /^(.+) (BENICIA|DIXON|FAIRFIELD|RIO VISTA|SUISUN CITY|VACAVILLE|VALLEJO|ELMIRA|BIRDS LANDING|CORDELIA|GREEN VALLEY|WINTERS|TRAVIS AFB) CA(?: (9\d{4}))?$/.exec(clean(fields['Property Address']))
  if (!m) throw Error('Missing or ambiguous property address')
  const address = site(m[1],m[2],m[3] || null)
  const legal = fields.Description?.trim() || null
  const prop = {property_type:'LandParcel', parcel_identifier:id, property_legal_description_text:legal}
  const subdivision = /SubdivisionName (.+?) SubdivisionName:/i.exec(legal)
  if (subdivision) prop.subdivision = subdivision[1].trim()
  const use = clean(fields.Class)
  if (/\b(?:SINGLE FAMILY|RESIDENTIAL|APARTMENT|DUPLEX|TRIPLEX)\b/.test(use)) prop.property_usage_type = 'Residential'
  else if (/\bCOMMERCIAL\b/.test(use)) prop.property_usage_type = 'Commercial'
  else if (/\bINDUSTRIAL\b/.test(use)) prop.property_usage_type = 'Industrial'
  else if (/\bAGRICULTURAL\b/.test(use)) prop.property_usage_type = 'Agricultural'
  if (/ - SINGLE FAMILY (?:RES|CONDOMINIUM\/PUD)$/.test(use)) {
    prop.number_of_units_type = 'One'
    prop.number_of_units = 1
  }
  return {prop,address}
}
function values(row) {
  const data = {}
  for (const cell of row.values) {
    if (Object.hasOwn(data,cell.column) || cell.isReplacedWithCustomValue) throw Error('Ambiguous history cell')
    data[cell.column] = cell.value
  }
  return data
}
async function acquireParcel({input,params,tools}) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || !valid(input.parcel_id) ||
      Object.keys(params ?? {}).length) throw Error('Only a ten-digit parcel_id string is accepted')
  const id = input.parcel_id
  for (const name of Object.keys(endpoints)) {
    const response = await tools.http.request(requestFor(name,id))
    if (response.status !== 200) throw Error('Assessor HTTP ' + response.status)
    const data = response.json()
    if (name === 'summary') summary(data,id)
    else if (!data.totalItems || !data.groups?.length) throw Error('No history')
    await tools.capture.save(name,response)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  s: (() => {
const clean = v => String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const invalid = /\b(?:UNASSIGNED|UNNAMED|UNKNOWN|UNK|NOT AVAILABLE|NOT ASSIGNED|NULL|NONE|N A|NA|VARIOUS|MULTIPLE|VACANT|TBA|TBD|TEST|UNAVAILABLE|INVALID|REDACTED|WITHHELD|PLACEHOLDER|NO (?:SITUS|ADDRESS|STREET)|BOX|X{2,})\b/
const suffix = {
  AVENUE:'Ave', BOULEVARD:'Blvd', STREET:'St', DRIVE:'Dr', ROAD:'Rd', HIGHWAY:'Hwy',
  COURT:'Ct', WAY:'Way', PLACE:'Pl', LANE:'Ln', CIRCLE:'Cir', TERRACE:'Ter',
  TRAIL:'Trl', PARKWAY:'Pkwy', ALLEY:'Aly', COVE:'Cv', LOOP:'Loop', SQUARE:'Sq',
  ROW:'Row', PASS:'Pass', RUN:'Run', PLAZA:'Plz', PARK:'Park', PATH:'Path',
  WALK:'Walk', GROVE:'Grv', RIDGE:'Rdg', BEND:'Bnd', POINT:'Pt', COMMON:'Cmn',
}
const direction = { EAST:'E', WEST:'W', NORTH:'N', SOUTH:'S' }
function unit(text) {
  if (!text) return null
  const m = /^(?:UNIT|APT|STE|SUITE|SPACE|#) *(?:SUITE )?([A-Z\d]+(?:-[A-Z\d]+)*)$/.exec(text)
  if (!m || invalid.test(m[1]) || /^0+$|^(?:UNIT|APT|STE|SUITE|SPACE|BLDG)$/.test(m[1]))
    throw Error('Missing or ambiguous unit')
  return m[1]
}
function site(line, city, zip, secondary = '') {
  const m = /^([1-9]\d{0,5}) ([A-Z\d][A-Z\d '.-]*?) ([A-Z]+)(?: ((?:UNIT|APT|STE|SUITE|SPACE|#).*))?$/.exec(line)
  if (!m || /^9{5,}$/.test(m[1]) || invalid.test(line) || invalid.test(city) ||
      !/^[A-Z][A-Z '-]+$/.test(city) || !suffix[m[3]] || !/[A-Z]/.test(m[2]) ||
      /\b(?:UNIT|APT|STE|SUITE|SPACE|BLDG|LOT|PMB)\b/.test(m[2]))
    throw Error('Invalid or incomplete property address')
  const inline = unit(m[4]), extra = unit(secondary)
  if (inline && extra && inline !== extra) throw Error('Conflicting site units')
  const parts = m[2].split(' ')
  const pre = parts.length > 1 && direction[parts[0]] ? direction[parts.shift()] : null
  const street = parts.join(' ')
  if (/\b(?:E|N|NE|NW|S|SE|SW|W)\b/.test(street)) throw Error('Ambiguous street direction')
  return {
    street_number:m[1], street_name:street, street_suffix_type:suffix[m[3]],
    street_pre_directional_text:pre, street_post_directional_text:null,
    unit_identifier:inline || extra, route_number:null, city_name:city,
    county_name:'Solano', state_code:'CA', country_code:'US',
    postal_code:zip, plus_four_postal_code:null,
  }
}
const origin = 'https://ca-solano.publicaccessnow.com'
const valid = id => typeof id === 'string' && /^(?!0{10}$)\d{10}$/.test(id)
const endpoints = {
  summary: ['/API/AccountSummary/AccountSummary/GetData','472'],
  transfers: ['/API/DataDisplay/DataSources/GetData','474'],
}
function requestFor(name, id) {
  const [path, moduleId] = endpoints[name]
  return {
    url:origin + path, method:'GET', headers:{ModuleId:moduleId, TabId:'39'},
    multiValueQueryString:name === 'summary' ? {p:[id]} : {p:[id], itemsPerPage:['500'], page:['1']},
  }
}
function summary(data, id) {
  const fields = {}
  for (const group of data.summaryData) for (const c of group.columnData) {
    const name = c.name.text, value = c.value.text
    if (Object.hasOwn(fields,name)) throw Error('Ambiguous property summary')
    fields[name] = value
  }
  if (!valid(id) || fields.APN !== id) throw Error('Assessor APN mismatch')
  const m = /^(.+) (BENICIA|DIXON|FAIRFIELD|RIO VISTA|SUISUN CITY|VACAVILLE|VALLEJO|ELMIRA|BIRDS LANDING|CORDELIA|GREEN VALLEY|WINTERS|TRAVIS AFB) CA(?: (9\d{4}))?$/.exec(clean(fields['Property Address']))
  if (!m) throw Error('Missing or ambiguous property address')
  const address = site(m[1],m[2],m[3] || null)
  const legal = fields.Description?.trim() || null
  const prop = {property_type:'LandParcel', parcel_identifier:id, property_legal_description_text:legal}
  const subdivision = /SubdivisionName (.+?) SubdivisionName:/i.exec(legal)
  if (subdivision) prop.subdivision = subdivision[1].trim()
  const use = clean(fields.Class)
  if (/\b(?:SINGLE FAMILY|RESIDENTIAL|APARTMENT|DUPLEX|TRIPLEX)\b/.test(use)) prop.property_usage_type = 'Residential'
  else if (/\bCOMMERCIAL\b/.test(use)) prop.property_usage_type = 'Commercial'
  else if (/\bINDUSTRIAL\b/.test(use)) prop.property_usage_type = 'Industrial'
  else if (/\bAGRICULTURAL\b/.test(use)) prop.property_usage_type = 'Agricultural'
  if (/ - SINGLE FAMILY (?:RES|CONDOMINIUM\/PUD)$/.test(use)) {
    prop.number_of_units_type = 'One'
    prop.number_of_units = 1
  }
  return {prop,address}
}
function values(row) {
  const data = {}
  for (const cell of row.values) {
    if (Object.hasOwn(data,cell.column) || cell.isReplacedWithCustomValue) throw Error('Ambiguous history cell')
    data[cell.column] = cell.value
  }
  return data
}
async function acquireParcel({input,params,tools}) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || !valid(input.parcel_id) ||
      Object.keys(params ?? {}).length) throw Error('Only a ten-digit parcel_id string is accepted')
  const id = input.parcel_id
  for (const name of Object.keys(endpoints)) {
    const response = await tools.http.request(requestFor(name,id))
    if (response.status !== 200) throw Error('Assessor HTTP ' + response.status)
    const data = response.json()
    if (name === 'summary') summary(data,id)
    else if (!data.totalItems || !data.groups?.length) throw Error('No history')
    await tools.capture.save(name,response)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })()
}

// A single portal lookup per selector. Identical read requests share a response
// only within this fetch. Include the full query, headers and body in the key.
export async function fetch(context) {
  const cache = new Map()
  const evidence = []
  const http = {}
  for (const method of ['get', 'request']) {
    http[method] = async (...args) => {
      const key = JSON.stringify([method, args])
      if (!cache.has(key)) cache.set(key, context.tools.http[method](...args))
      return cache.get(key)
    }
  }
  for (const [section, read] of Object.entries(reports)) {
    const names = new Set()
    const capture = {
      async save(name, response) {
        if (names.has(name)) throw Error('DUPLICATE_CAPTURE')
        names.add(name)
        const existing = evidence.find(e => e.response === response && e.name === name)
        if (existing) existing.sections += section
        else evidence.push({ sections: section, name, response })
      }
    }
    await read({ ...context, tools: { ...context.tools, http, capture } })
    if (!names.size) throw Error('EMPTY_REPORT')
  }
  for (const { sections, name, response } of evidence) {
    await context.tools.capture.save(sections + '-' + name, response)
  }
}
