// Report sections from api.paslc.gov for a single parcel.
const reports = {
  c: (() => {
const tables = [
  'totalarea',
  'building',
  'sketchsubarea',
  'sfyi',
  'sale',
  'permit',
  'assessmentvalue',
  'exemption',
]
const optional = ['building', 'sketchsubarea', 'sfyi', 'sale', 'permit', 'assessmentvalue', 'exemption']
const api = 'https://api.paslc.gov/recordcarddata/api/re/'
function parcel(v) {
  const m = typeof v === 'string' && /^(\d{4})-?(\d{3})-?(\d{4})-?(\d{3})[-/]?(\d)$/.exec(v)
  if (!m || /^0+$/.test(m.slice(1).join(''))) throw Error('Expected a Saint Lucie parcel identifier')
  return m.slice(1).join('-')
}
function account(index, id) {
  if (
    index?.ParcelID !== id ||
    index.IsPersonalPropertyFlag !== false ||
    !Number.isSafeInteger(index.PropertyID) ||
    index.PropertyID <= 0 ||
    index.AccountNumber !== index.PropertyID ||
    !Number.isInteger(index.YearID) ||
    index.YearID < 1900
  )
    throw Error('Wrong parcel or account')
  return String(index.PropertyID)
}
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function situs(card) {
  const line = clean(card.SiteAddress),
    city = clean(card.SiteCity)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|N|S|E|W) )?([A-Z0-9 '\-]+?) (RD|ST|TER|AVE|AV|CT|BLVD|DR|PL|WAY|LN|CIR|PKWY|TRL|HWY|SQ|LOOP|RUN|TRCE|CV|PATH|PT|PLZ|XING|WALK|BND|VW|LNDG|VIS|ISLE|KY|PASS)(?: (NE|NW|SE|SW|N|S|E|W))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^[A-Z][A-Z '\-]+$/.test(city) ||
    /\b(?:UNIT|STE|SUITE|APT|PO BOX|LOT|BLDG)\b/.test(m[3]) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|UNASSIGNED|UNAVAILABLE|NOT AVAILABLE|NO ADDRESS|NO SITUS|VACANT|PENDING|TBD|WITHHELD|REDACTED|EXEMPT|CONFIDENTIAL|TEST|UNNAMED)\b/.test(
      line + ' ' + city,
    ) ||
    (m[6] && /^[-0]+$/.test(m[6])) ||
    clean(card.SiteAddress2)
  )
    throw Error('Missing or ambiguous property address')
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  // Zip, City, State and Street1 on the card belong to the mailing address.
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    county_name: 'St. Lucie',
    state_code: 'FL',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
function check(rows, index) {
  const c = rows.baserecordcard?.[0]
  if (rows.baserecordcard?.length !== 1 || c.ParcelID !== index.ParcelID)
    throw Error('Conflicting record card')
  for (const [key, values] of Object.entries(rows)) {
    const ids = new Set()
    if (!Array.isArray(values) || !values.length) throw Error('Missing ' + key)
    for (const r of values) {
      if (
        r.PropertyID !== index.PropertyID ||
        !Number.isInteger(r.YearID) ||
        r.YearID < 1800 ||
        r.YearID > index.YearID ||
        (!['assessmentvalue', 'exemption'].includes(key) && r.YearID !== index.YearID) ||
        !Number.isSafeInteger(r.RowID) ||
        ids.has(r.RowID)
      )
        throw Error('Wrong account, year or repeated row in ' + key)
      ids.add(r.RowID)
    }
  }
  return situs(c)
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  const id = parcel(input.parcel_id)
  async function get(key, selector) {
    const response = await tools.http.request({
      method: 'GET',
      url: api + key + '/' + selector,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      },
    })
    if (response.status === 404 && optional.includes(key) && response.json().status === 404) return null
    if (response.status !== 200) throw Error('PASLC ' + key + ' HTTP ' + response.status)
    const body = response.json()
    if (!body) throw Error('Missing ' + key)
    await tools.capture.save(key, response)
    return body
  }
  const index = await get('propertyindex', id.replace(/-/g, ''))
  const selector = account(index, id)
  const rows = { baserecordcard: await get('baserecordcard', selector) }
  check(rows, index)
  for (const key of tables) {
    const values = await get(key, selector)
    if (values) rows[key] = values
  }
  check(rows, index)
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
  t: (() => {
const tables = ['assessmentvalue', 'exemption', 'specialassessment']
const optional = ['exemption', 'specialassessment']
const api = 'https://api.paslc.gov/recordcarddata/api/re/'
function parcel(v) {
  const m = typeof v === 'string' && /^(\d{4})-?(\d{3})-?(\d{4})-?(\d{3})[-/]?(\d)$/.exec(v)
  if (!m || /^0+$/.test(m.slice(1).join(''))) throw Error('Expected a Saint Lucie parcel identifier')
  return m.slice(1).join('-')
}
function account(index, id) {
  if (
    index?.ParcelID !== id ||
    index.IsPersonalPropertyFlag !== false ||
    !Number.isSafeInteger(index.PropertyID) ||
    index.PropertyID <= 0 ||
    index.AccountNumber !== index.PropertyID ||
    !Number.isInteger(index.YearID) ||
    index.YearID < 1900
  )
    throw Error('Wrong parcel or account')
  return String(index.PropertyID)
}
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function situs(card) {
  const line = clean(card.SiteAddress),
    city = clean(card.SiteCity)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|N|S|E|W) )?([A-Z0-9 '\-]+?) (RD|ST|TER|AVE|AV|CT|BLVD|DR|PL|WAY|LN|CIR|PKWY|TRL|HWY|SQ|LOOP|RUN|TRCE|CV|PATH|PT|PLZ|XING|WALK|BND|VW|LNDG|VIS|ISLE|KY|PASS)(?: (NE|NW|SE|SW|N|S|E|W))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^[A-Z][A-Z '\-]+$/.test(city) ||
    /\b(?:UNIT|STE|SUITE|APT|PO BOX|LOT|BLDG)\b/.test(m[3]) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|UNASSIGNED|UNAVAILABLE|NOT AVAILABLE|NO ADDRESS|NO SITUS|VACANT|PENDING|TBD|WITHHELD|REDACTED|EXEMPT|CONFIDENTIAL|TEST|UNNAMED)\b/.test(
      line + ' ' + city,
    ) ||
    (m[6] && /^[-0]+$/.test(m[6])) ||
    clean(card.SiteAddress2)
  )
    throw Error('Missing or ambiguous property address')
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  // Zip, City, State and Street1 on the card belong to the mailing address.
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    county_name: 'St. Lucie',
    state_code: 'FL',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
function check(rows, index) {
  const c = rows.baserecordcard?.[0]
  if (rows.baserecordcard?.length !== 1 || c.ParcelID !== index.ParcelID)
    throw Error('Conflicting record card')
  for (const [key, values] of Object.entries(rows)) {
    const ids = new Set()
    if (!Array.isArray(values) || !values.length) throw Error('Missing ' + key)
    for (const r of values) {
      if (
        r.PropertyID !== index.PropertyID ||
        !Number.isInteger(r.YearID) ||
        r.YearID < 1800 ||
        r.YearID > index.YearID ||
        (!['assessmentvalue', 'exemption'].includes(key) && r.YearID !== index.YearID) ||
        !Number.isSafeInteger(r.RowID) ||
        ids.has(r.RowID)
      )
        throw Error('Wrong account, year or repeated row in ' + key)
      ids.add(r.RowID)
    }
  }
  return situs(c)
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  const id = parcel(input.parcel_id)
  async function get(key, selector) {
    const response = await tools.http.request({
      method: 'GET',
      url: api + key + '/' + selector,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      },
    })
    if (response.status === 404 && optional.includes(key) && response.json().status === 404) return null
    if (response.status !== 200) throw Error('PASLC ' + key + ' HTTP ' + response.status)
    const body = response.json()
    if (!body) throw Error('Missing ' + key)
    await tools.capture.save(key, response)
    return body
  }
  const index = await get('propertyindex', id.replace(/-/g, ''))
  const selector = account(index, id)
  const rows = { baserecordcard: await get('baserecordcard', selector) }
  check(rows, index)
  for (const key of tables) {
    const values = await get(key, selector)
    if (values) rows[key] = values
  }
  check(rows, index)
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
