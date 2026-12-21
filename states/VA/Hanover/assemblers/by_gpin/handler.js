// Hanover County public CivQuest. Informational use only. No resale.
// Request only parcel facts, never party names, mailing fields or consideration.
const layers = {
  master: [
    0,
    'GPIN,GPIN_1,PARCELID,PARCELSTATUS,PROPERTYADDRESS,HOUSENUMBER,STREET,STREETSUFFIX,CITY,ZIP,LEGALAREAACRES,ACRES_NUM,LEGALDESC,ZONING,SubdivisionDesc,Lot,Block,YEARBUILT,LIVINGAREA',
  ],
  buildings: [
    34,
    'GPIN,PARCELID,BID,STORIES,EXTERIORWALL1,EXTERIORWALL2,FOUNDATION,ROOFCOVER,ROOFTYPE,HEATTYPE,CENTRALAIR,LIVINGAREA,YEARBUILT,FoundationConstruction,INTERIORWALL1,INTERIORFLOORCOVERING',
  ],
  valuations: [
    32,
    'GPIN,PARCELID,SAVEDATE,FISCALYEARLABEL,FISCALYEAR,FINALSAVENUMBER,LANDVALUE,IMPROVEMENTVALUE,TOTALVALUE',
  ],
  transfers: [36, 'GPIN,PARCELID,SALEDATE,DEEDBOOK,DEEDPAGE'],
}
const valid = (id) =>
  typeof id === 'string' && /^\d{4}-\d{2}-\d{4}$/.test(id) && id !== '0000-00-0000'
function request(name, id) {
  const [layer, fields] = layers[name]
  const master = layer === 0
  return {
    method: 'GET',
    url:
      'https://maps.civ.quest/arcgis/rest/services/Hanover/Public/FeatureServer/' +
      layer +
      '/query',
    multiValueQueryString: {
      where: ["GPIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      ...(master ? { returnCentroid: ['true'], outSR: ['4326'] } : {}),
      resultRecordCount: [master ? '2' : '500'],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  if (!valid(id) || d?.error || d?.exceededTransferLimit || !Array.isArray(d?.features))
    return false
  const master = layers[name][0] === 0
  if (
    master ? d.features.length !== 1 || d.spatialReference?.wkid !== 4326 : d.features.length >= 500
  )
    return false
  const fields = layers[name][1].split(',')
  return d.features.every((f) => {
    const a = f?.attributes
    return (
      a?.GPIN === id &&
      (!master || a.GPIN_1 === id) &&
      typeof a.PARCELID === 'string' &&
      /^\d+$/.test(a.PARCELID) &&
      Object.keys(a).length === fields.length &&
      fields.every((k) => Object.hasOwn(a, k))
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
// Match exact GPIN and assessor PARCELID. Empty tables still need their own request.
export async function assemble({ dataset, sources, tools, emit }) {
  const other = { parcel: 'buildings', assessments: 'valuations', events: 'transfers' }[dataset.id]
  if (!other) throw Error('INVALID_DATASET')
  const records = new Map()
  for (const name of ['master', other]) {
    for (const input of sources[name]) {
      const [c] = input.captures
      const id = /^GPIN='([^']+)'$/.exec(c?.request?.multiValueQueryString?.where?.[0])?.[1]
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
      if (name === 'master') {
        if (records.has(id)) throw Error('DUPLICATE_MASTER')
        records.set(id, { master: c, parcel: data.features[0].attributes.PARCELID })
        continue
      }
      const row = records.get(id)
      if (!row || row.other || data.features.some((f) => f.attributes.PARCELID !== row.parcel))
        throw Error('AMBIGUOUS_JOIN')
      row.other = c
      if (name === 'transfers') {
        // Sales History holds one event. Never collapse two deeds into the same dated fact.
        // The public history repeats 1754-01-01 on unrelated deed references.
        const dates = data.features
          .map((f) => f.attributes.SALEDATE)
          .filter((d) => d !== '1754-01-01')
        if (
          !dates.every((d) => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d)) ||
          new Set(dates).size !== dates.length
        )
          throw Error('AMBIGUOUS_TRANSFER')
        row.dates = dates.sort()
      }
    }
  }
  for (const [id, row] of records) {
    if (!row.other) throw Error('MISSING_LAYER')
    const keys = row.dates?.length ? row.dates.map((date) => id + '_' + date) : [id]
    for (const record_key of keys)
      await emit({
        record_key,
        parcel: { parcel_identifier: id },
        captures: [
          { name: 'master', from: row.master },
          { name: other, from: row.other },
        ],
      })
  }
}
