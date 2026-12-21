// Report sections from gis.columbiacountyga.gov for a single parcel.
const reports = {
  c: (() => {
// Columbia County GIS. Layer 1054 is the address detail for the requested
// parcel. ParcelFacilityID also identifies the parcel on the assessor map.
const root = 'https://gis.columbiacountyga.gov/host/rest/services/'
const maps = root + 'MapsOnline/QueryLayers_View/MapServer/'
const mainURL = root + 'Applications/iasParcelsWM/MapServer/1003/query'
const key = 'ParcelNum'
function requests(id) {
  if (typeof id !== 'string' || !/^(?=.*[1-9])[A-Z0-9]\d{2}[ A-Z]\d{3}[A-Z0-9]{0,4}$/.test(id))
    throw Error('Expected Columbia parcel ID with original spacing')
  const get = (url, field, polygon) => ({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [field + "='" + id + "'"],
      outFields: ['*'],
      returnGeometry: [String(polygon)],
      ...(polygon ? { outSR: ['4326'] } : {}),
      f: ['json'],
    },
  })
  return { records: get(mainURL, key, true), site: get(maps + '1054/query', 'PARCELGIS', false) }
}
function rows(body, field, id) {
  if (
    body?.error ||
    body?.exceededTransferLimit ||
    !Array.isArray(body?.features) ||
    !body.features.length
  )
    throw Error('Missing or incomplete ' + field + ' records')
  const seen = new Set()
  return body.features.map(({ attributes: r }) => {
    if (
      r?.[field] !== id ||
      !Number.isSafeInteger(r.OBJECTID) ||
      r.OBJECTID <= 0 ||
      seen.has(r.OBJECTID)
    )
      throw Error('Conflicting ' + field + ' record')
    seen.add(r.OBJECTID)
    return r
  })
}
function primary(points) {
  const matches = points.filter((p) => p.ISPRIMARY === 'YES')
  if (
    matches.length !== 1 ||
    matches[0].STATUS !== 'A' ||
    points.some((p) => !['YES', 'NO'].includes(p.ISPRIMARY))
  )
    throw Error('Expected one active primary address')
  return matches[0]
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Supply only parcel_id')
  const id = input.parcel_id,
    plan = requests(id)
  async function load(name, field) {
    const response = await tools.http.request(plan[name])
    if (response.status !== 200) throw Error('GIS HTTP ' + response.status)
    const data = rows(response.json(), field, id)
    await tools.capture.save(name, response)
    return data
  }
  const data = await load('records', key)
  const site = primary(await load('site', 'PARCELGIS'))
  if (
    data.length !== 1 ||
    !/^PIN[0-9]+$/.test(data[0].ParcelFacilityID) ||
    site.PARCELFACILITYID !== data[0].ParcelFacilityID
  )
    throw Error('Mismatched assessor parcel and primary address')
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
// Columbia County GIS. Layer 1054 is the address detail for the requested
// parcel. ParcelFacilityID also identifies the parcel on the assessor map.
const root = 'https://gis.columbiacountyga.gov/host/rest/services/'
const maps = root + 'MapsOnline/QueryLayers_View/MapServer/'
const mainURL = maps + '1056/query'
const key = 'SALE_PARCEL_ID'
function requests(id) {
  if (typeof id !== 'string' || !/^(?=.*[1-9])[A-Z0-9]\d{2}[ A-Z]\d{3}[A-Z0-9]{0,4}$/.test(id))
    throw Error('Expected Columbia parcel ID with original spacing')
  const get = (url, field, polygon) => ({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [field + "='" + id + "'"],
      outFields: ['*'],
      returnGeometry: [String(polygon)],
      ...(polygon ? { outSR: ['4326'] } : {}),
      f: ['json'],
    },
  })
  return { records: get(mainURL, key, false), site: get(maps + '1054/query', 'PARCELGIS', false) }
}
function rows(body, field, id) {
  if (
    body?.error ||
    body?.exceededTransferLimit ||
    !Array.isArray(body?.features) ||
    !body.features.length
  )
    throw Error('Missing or incomplete ' + field + ' records')
  const seen = new Set()
  return body.features.map(({ attributes: r }) => {
    if (
      r?.[field] !== id ||
      !Number.isSafeInteger(r.OBJECTID) ||
      r.OBJECTID <= 0 ||
      seen.has(r.OBJECTID)
    )
      throw Error('Conflicting ' + field + ' record')
    seen.add(r.OBJECTID)
    return r
  })
}
function primary(points) {
  const matches = points.filter((p) => p.ISPRIMARY === 'YES')
  if (
    matches.length !== 1 ||
    matches[0].STATUS !== 'A' ||
    points.some((p) => !['YES', 'NO'].includes(p.ISPRIMARY))
  )
    throw Error('Expected one active primary address')
  return matches[0]
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Supply only parcel_id')
  const id = input.parcel_id,
    plan = requests(id)
  async function load(name, field) {
    const response = await tools.http.request(plan[name])
    if (response.status !== 200) throw Error('GIS HTTP ' + response.status)
    const data = rows(response.json(), field, id)
    await tools.capture.save(name, response)
    return data
  }
  const data = await load('records', key)
  const site = primary(await load('site', 'PARCELGIS'))
  if (data.some((s) => s.SALE_PARCEL_LONG !== id)) throw Error('Sale parcel mismatch')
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
