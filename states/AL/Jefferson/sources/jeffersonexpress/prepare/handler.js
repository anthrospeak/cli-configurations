// Report sections from jeffersonexpress.capturecama.com for a single parcel.
const reports = {
  c: (() => {
async function assess(input, tools) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{16}$/.test(input.parcel_id)
  )
    throw Error('Expected only a 16-digit parcel_id string')
  // The portal uses spaces and a decimal point in Jefferson parcel numbers.
  const parcelno = input.parcel_id.replace(
    /^(..)(..)(..)(.)(...)(...)(...)$/,
    '$1 $2 $3 $4 $5 $6.$7',
  )
  const expressUrl = 'https://jeffersonexpress.capturecama.com'
  async function get(method, name, params = {}) {
    const response = await tools.http.request({
      url: expressUrl + '/Get' + method,
      method: 'POST',
      json: {
        tenantUrl: 'https://eringcapture.jccal.org',
        expressUrl,
        reserved: '',
        parcelno,
        ...params,
      },
    })
    if (response.status !== 200) throw Error(method + ' HTTP ' + response.status)
    const rows = response.json()
    if (
      !Array.isArray(rows) ||
      rows.some(
        (r) =>
          (name !== 'years' && !r.ParcelNo && !r.ParcelNum) ||
          [r.ParcelNo, r.ParcelNum].some(
            (v) => v != null && (typeof v !== 'string' || v.trim() !== parcelno),
          ) ||
          (params.recordyear && name !== 'payments' && r.RecordYear !== params.recordyear),
      ) ||
      (method === 'ParcelDetail' && rows.length !== 1)
    )
      throw Error('Invalid ' + method + ' response')
    await tools.capture.save(name, response)
    return rows
  }
  const years = await get('ParcelSpecificSearchYears', 'years', { proptype: 'RP' })
  const values = years.map((r) => r.RecordYear)
  if (
    !values.length ||
    values.some((y) => !Number.isInteger(y) || y < 1900) ||
    new Set(values).size !== values.length
  )
    throw Error('Missing or ambiguous assessment years')
  const recordyear = Math.max(...values)
  const [current] = await get('ParcelDetail', 'current', { recordyear })
  return { get, recordyear, years, current }
}

async function buildings(get, recordyear) {
  const rows = await get('BldgDetail', 'buildings', { recordyear })
  await get('MiscImpDetail', 'misc', { recordyear })
  if (
    new Set(rows.map((b) => b.BldgNo)).size !== rows.length ||
    rows.some((b) => !/^\d+$/.test(b.BldgNo) || !Number.isSafeInteger(b.Id))
  )
    throw Error('Invalid building identifiers')
  for (const b of rows) {
    for (const method of ['Appendage', 'ConstUnits', 'ExtFeature']) {
      await get(method + 'Detail', method.toLowerCase() + '-' + b.BldgNo, {
        recordyear,
        bldgid: b.Id,
      })
    }
  }
}

async function acquireParcel({ input, tools }) {
  const { get, recordyear, current } = await assess(input, tools)
  if (current.ReceiptNo)
    await get('TaxDetail', 'charges-' + recordyear, { recordyear, receiptnum: current.ReceiptNo })
  await get('LandDetail', 'land', { recordyear })
  await get('DeedDetail', 'deeds')
  await buildings(get, recordyear)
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
async function assess(input, tools) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{16}$/.test(input.parcel_id)
  )
    throw Error('Expected only a 16-digit parcel_id string')
  // The portal uses spaces and a decimal point in Jefferson parcel numbers.
  const parcelno = input.parcel_id.replace(
    /^(..)(..)(..)(.)(...)(...)(...)$/,
    '$1 $2 $3 $4 $5 $6.$7',
  )
  const expressUrl = 'https://jeffersonexpress.capturecama.com'
  async function get(method, name, params = {}) {
    const response = await tools.http.request({
      url: expressUrl + '/Get' + method,
      method: 'POST',
      json: {
        tenantUrl: 'https://eringcapture.jccal.org',
        expressUrl,
        reserved: '',
        parcelno,
        ...params,
      },
    })
    if (response.status !== 200) throw Error(method + ' HTTP ' + response.status)
    const rows = response.json()
    if (
      !Array.isArray(rows) ||
      rows.some(
        (r) =>
          (name !== 'years' && !r.ParcelNo && !r.ParcelNum) ||
          [r.ParcelNo, r.ParcelNum].some(
            (v) => v != null && (typeof v !== 'string' || v.trim() !== parcelno),
          ) ||
          (params.recordyear && name !== 'payments' && r.RecordYear !== params.recordyear),
      ) ||
      (method === 'ParcelDetail' && rows.length !== 1)
    )
      throw Error('Invalid ' + method + ' response')
    await tools.capture.save(name, response)
    return rows
  }
  const years = await get('ParcelSpecificSearchYears', 'years', { proptype: 'RP' })
  const values = years.map((r) => r.RecordYear)
  if (
    !values.length ||
    values.some((y) => !Number.isInteger(y) || y < 1900) ||
    new Set(values).size !== values.length
  )
    throw Error('Missing or ambiguous assessment years')
  const recordyear = Math.max(...values)
  const [current] = await get('ParcelDetail', 'current', { recordyear })
  return { get, recordyear, years, current }
}

async function acquireParcel({ input, tools }) {
  const { get, recordyear, years, current } = await assess(input, tools)
  await get('TaxPmts', 'payments', { recordyear })
  await get('OwnershipHistory', 'rolls')
  for (const { RecordYear: y } of years) {
    const card =
      y === recordyear ? current : (await get('ParcelDetail', 'year-' + y, { recordyear: y }))[0]
    if (card?.ReceiptNo)
      await get('TaxDetail', 'charges-' + y, { recordyear: y, receiptnum: card.ReceiptNo })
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
