// Hampton permits public searches by land record serial number (IT-036).
// Do not project owner, mailing, grantor or unallocated consideration fields.
const layers = {
  master: [
    'Layers/MapServer/5',
    'LRSNum,LRSN,PIN,AppStat,LocAddr,LocCity,LocState,LocZip,PCDesc,ZoneDesc,Legal1,Legal2,Legal3,LegalAc',
  ],
  sites: [
    'Layers/MapServer/1',
    'GISLRSN,FullAdd,ADDRESS,SUB_ADD,DIRECTION,NAME,TYPE_ABBR,CITY,STATE,ZIP',
  ],
  buildings: ['Layers/MapServer/3', 'LRSNum,LRSN,PIN,YrBuilt,ImpStat'],
  valuations: [
    'Web/CQ_RealEstate_Tables/MapServer/5',
    'lrsn,FiscalYear,EffDate,eff_year,val_seq_no,Land,Impr,Total',
  ],
  transfers: ['Web/CQ_RealEstate_Tables/MapServer/0', 'lrsn,TransferDate,SeqNo,Deed'],
}
const valid = (id) =>
  typeof id === 'string' && /^[0-9]{1,10}$/.test(id) && !/^0+$/.test(id) && Number(id) <= 2147483647
function request(name, id) {
  const [path, fields] = layers[name]
  const key = fields.split(',')[0]
  const site = name === 'sites'
  return {
    method: 'GET',
    url: 'https://webgis3.hampton.gov/server/rest/services/' + path + '/query',
    multiValueQueryString: {
      where: [key === 'lrsn' ? 'lrsn=' + id : key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(site)],
      ...(site ? { outSR: ['4326'] } : {}),
      resultRecordCount: [site || name === 'master' ? '2' : '500'],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  if (!valid(id) || d?.error || d?.exceededTransferLimit || !Array.isArray(d?.features))
    return false
  const single = name === 'master' || name === 'sites'
  if (single ? d.features.length !== 1 : d.features.length >= 500) return false
  if (
    name === 'sites' &&
    (d.geometryType !== 'esriGeometryPoint' || d.spatialReference?.wkid !== 4326)
  )
    return false
  const fields = layers[name][1].split(',')
  return d.features.every((f) => {
    const a = f?.attributes
    if (!a || Object.keys(a).length !== fields.length || !fields.every((k) => Object.hasOwn(a, k)))
      return false
    if (fields[0] === 'lrsn') return a.lrsn === Number(id)
    if (fields[0] === 'GISLRSN') return a.GISLRSN === id
    return (
      a.LRSNum === id && a.LRSN === Number(id) && typeof a.PIN === 'string' && a.PIN.trim() !== ''
    )
  })
}
function matches(actual, name, id) {
  const expected = request(name, id)
  const q = actual?.multiValueQueryString
  return (
    actual?.url === expected.url &&
    actual.method === 'GET' &&
    Object.keys(actual).sort().join() === 'method,multiValueQueryString,url' &&
    q &&
    Object.keys(q).length === Object.keys(expected.multiValueQueryString).length &&
    Object.entries(expected.multiValueQueryString).every(
      ([k, [v]]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v,
    )
  )
}
const names = Object.keys(layers)
// Match the string selector even for empty histories. Never join by address,
// PIN formatting or converting a numeric history key back into an identifier.
export async function assemble({ dataset, sources, tools, emit }) {
  const events = dataset.id === 'events'
  const selected = names.filter((n) => n !== (events ? 'valuations' : 'transfers'))
  const records = new Map()
  for (const name of selected) {
    for (const input of sources[name]) {
      const [c] = input.captures
      const where = c?.request?.multiValueQueryString?.where?.[0]
      const id = /^(?:lrsn=(\d+)|(?:LRSNum|GISLRSN)='(\d+)')$/.exec(where)?.slice(1).find(Boolean)
      if (
        !valid(id) ||
        input.captures.length !== 1 ||
        c.name !== name ||
        !matches(c.request, name, id) ||
        (input.source_http_request && !matches(input.source_http_request, name, id)) ||
        (input.request_identifier != null && input.request_identifier !== id) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id)
      )
        throw Error('INVALID_LAYER_REQUEST')
      const data = JSON.parse(tools.readText(c))
      if (!validRows(name, id, data)) throw Error('INVALID_LAYER_ROWS')
      if (!records.has(id)) records.set(id, {})
      const row = records.get(id)
      if (row[name]) throw Error('DUPLICATE_LAYER')
      row[name] = c
      if (name === 'transfers') {
        // A Sales History group has one date and no deed field. Do not
        // collapse two instruments on the same day into identical records.
        const dates = data.features.map((f) => f.attributes.TransferDate)
        if (!dates.every(Number.isSafeInteger) || new Set(dates).size !== dates.length)
          throw Error('AMBIGUOUS_TRANSFER')
        row.dates = dates.sort((a, b) => a - b)
      }
      if (name === 'master') row.pin = data.features[0].attributes.PIN
      if (name === 'buildings' && data.features.some((f) => f.attributes.PIN !== row.pin))
        throw Error('PIN_CONFLICT')
    }
  }
  for (const [id, row] of records) {
    if (selected.some((name) => !row[name])) throw Error('MISSING_LAYER')
    const keys = events && row.dates.length ? row.dates.map((date) => id + '_' + date) : [id]
    for (const record_key of keys)
      await emit({
        record_key,
        parcel: { parcel_identifier: id },
        captures: selected.map((name) => ({ name, from: row[name] })),
      })
  }
}
