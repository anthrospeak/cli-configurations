// Report sections from services1.arcgis.com for a single parcel.
const reports = {
  c: (() => {
// All tables are part of the county assessor's current Realware parcel service.
const service = 'https://services1.arcgis.com/BajuNXbtZNiBKFkx/arcgis/rest/services/AsrTblsCy/FeatureServer/'
const tables = {"7": "assessment", "11": "situs", "8": "improvements"}
function rows(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Realware response')
  return data.features.map(({attributes: row}) => {
    if (!row || row.PARCELNO !== id || !/^R\d+$/.test(row.ACCOUNTNO) ||
        !/^20\d\d$/.test(row.BUILDDATEID) || (row.STATUSCODE && row.STATUSCODE !== 'A'))
      throw Error('Conflicting parcel or inactive record')
    return row
  })
}

async function acquireParcel({input, tools, params}) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length ||
      typeof input.parcel_id !== 'string') throw Error('Only parcel_id is accepted')
  const value = input.parcel_id.toUpperCase()
  if (!/^(?:\d{8}[A-Z]?|\d{3}-\d{2}-\d{3}[A-Z]?|13\d{11})$/.test(value))
    throw Error('Expected a Yavapai parcel number')
  const full = value.length === 13
  const split = full ? Number(value.slice(10,12)) : 0
  if (split > 26) throw Error('Unknown parcel split')
  const id = full ? value.slice(2,10) + (split ? String.fromCharCode(64+split) : '') : value.replace(/-/g,'')
  for (const [table,name] of Object.entries(tables)) {
    const response = await tools.http.request({
      url: service+table+'/query', method:'GET',
      multiValueQueryString: {
        where: ["PARCELNO='"+id+"'" + (table === '7' && full ? " AND CHECKDIGIT='"+value.slice(-1)+"'" : '')],
        f:['json'],outFields:['*'],returnGeometry:['false'],orderByFields:['OBJECTID ASC'],
      },
    })
    if (response.status !== 200) throw Error('Realware HTTP '+response.status)
    const found = rows(response.json(),id)
    if ((name !== 'improvements' && !found.length) || (['assessment','situs'].includes(name) && found.length !== 1))
      throw Error('Missing or ambiguous parcel '+name)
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
// All tables are part of the county assessor's current Realware parcel service.
const service = 'https://services1.arcgis.com/BajuNXbtZNiBKFkx/arcgis/rest/services/AsrTblsCy/FeatureServer/'
const tables = {"9": "sales", "11": "situs", "7": "assessment"}
function rows(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Realware response')
  return data.features.map(({attributes: row}) => {
    if (!row || row.PARCELNO !== id || !/^R\d+$/.test(row.ACCOUNTNO) ||
        !/^20\d\d$/.test(row.BUILDDATEID) || (row.STATUSCODE && row.STATUSCODE !== 'A'))
      throw Error('Conflicting parcel or inactive record')
    return row
  })
}

async function acquireParcel({input, tools, params}) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length ||
      typeof input.parcel_id !== 'string') throw Error('Only parcel_id is accepted')
  const value = input.parcel_id.toUpperCase()
  if (!/^(?:\d{8}[A-Z]?|\d{3}-\d{2}-\d{3}[A-Z]?|13\d{11})$/.test(value))
    throw Error('Expected a Yavapai parcel number')
  const full = value.length === 13
  const split = full ? Number(value.slice(10,12)) : 0
  if (split > 26) throw Error('Unknown parcel split')
  const id = full ? value.slice(2,10) + (split ? String.fromCharCode(64+split) : '') : value.replace(/-/g,'')
  for (const [table,name] of Object.entries(tables)) {
    const response = await tools.http.request({
      url: service+table+'/query', method:'GET',
      multiValueQueryString: {
        where: ["PARCELNO='"+id+"'" + (table === '7' && full ? " AND CHECKDIGIT='"+value.slice(-1)+"'" : '')],
        f:['json'],outFields:['*'],returnGeometry:['false'],orderByFields:['OBJECTID ASC'],
      },
    })
    if (response.status !== 200) throw Error('Realware HTTP '+response.status)
    const found = rows(response.json(),id)
    if ((name !== 'improvements' && !found.length) || (['assessment','situs'].includes(name) && found.length !== 1))
      throw Error('Missing or ambiguous parcel '+name)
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
