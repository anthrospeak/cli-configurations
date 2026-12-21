// Report sections from www.manateepao.gov for a single parcel.
const reports = {
  c: (() => {
const base = 'https://www.manateepao.gov/wp-content/themes/frontier-child/models/pao-model-'

async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{5,12}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  ) {
    throw Error('Expected only a Manatee parcel_id as text')
  }
  const parid = input.parcel_id
  const owner = await tools.http.request({
    method: 'POST',
    url: base + 'owner.php',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body:
      'data=' +
      encodeURIComponent(JSON.stringify({ parid, ownerType: '', parcel_type: 'real_property' })),
  })
  if (owner.status !== 200) throw Error('Appraiser HTTP ' + owner.status)
  const $ = tools.cheerio.load(owner.text())
  const id = $('.row.no-gutters').first().children().eq(1).children('b').text().trim()
  if (id !== parid) throw Error('Appraiser parcel mismatch')
  await tools.capture.save('owner', owner)
  for (const name of ['sales', 'land', 'buildings', 'features']) {
    const response = await tools.http.request({
      method: 'GET',
      url: base + name + '.php',
      multiValueQueryString: { parid: [parid] },
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const data = response.json()
    if (!Array.isArray(data.rows) || !Array.isArray(data.cols))
      throw Error('Missing appraiser table ' + name)
    await tools.capture.save(name, response)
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
  t: (() => {
const base = 'https://www.manateepao.gov/wp-content/themes/frontier-child/models/pao-model-'

async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{5,12}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  ) {
    throw Error('Expected only a Manatee parcel_id as text')
  }
  const parid = input.parcel_id
  const owner = await tools.http.request({
    method: 'POST',
    url: base + 'owner.php',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body:
      'data=' +
      encodeURIComponent(JSON.stringify({ parid, ownerType: '', parcel_type: 'real_property' })),
  })
  if (owner.status !== 200) throw Error('Appraiser HTTP ' + owner.status)
  const $ = tools.cheerio.load(owner.text())
  const id = $('.row.no-gutters').first().children().eq(1).children('b').text().trim()
  if (id !== parid) throw Error('Appraiser parcel mismatch')
  await tools.capture.save('owner', owner)
  for (const name of ['value-history']) {
    const response = await tools.http.request({
      method: 'GET',
      url: base + name + '.php',
      multiValueQueryString: { parid: [parid] },
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const data = response.json()
    if (!Array.isArray(data.rows) || !Array.isArray(data.cols))
      throw Error('Missing appraiser table ' + name)
    await tools.capture.save(name, response)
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
