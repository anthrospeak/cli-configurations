// City of Virginia Beach. Project only situs, property, valuation or deed evidence.
// The city requires a disclaimer on applications displaying modified Property Sales
// data. See https://www.arcgis.com/home/item.html?id=948bc15e637c4bd6a65fb94ae633e052
const layers = {
  sites: [
    'Residential_Address_Points_w_Housing_Structure',
    'GPIN,STR_NUM,STR_NAME,STR_TYPE,STR_DIR,STR_UNIT,ZIP_CODE,ZIP_EXT,PROP_ADDRESS,IS_PRIMARY,LAND_USE,ZONING,YEAR_BUILT,LEGAL_DESCR,LOT_NUMBER,LATITUDE,LONGITUDE,LAND_VALUE,IMPROVEMENT_VALUE,TOTAL_VALUE',
    2,
  ],
  transfers: [
    'Property_Sales_',
    'GPIN,Street_Address,City,State,Zip_Code,Sales_Date,Document_Number,Deed_Book,Deed_Page',
    500,
  ],
}
const valid = (id) => typeof id === 'string' && /^\d{14}$/.test(id) && !/^0+$/.test(id)
function request(name, id) {
  const [service, fields, limit] = layers[name]
  return {
    method: 'GET',
    url:
      'https://services2.arcgis.com/CyVvlIiUfRBmMQuu/arcgis/rest/services/' +
      service +
      '/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["GPIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: [String(limit)],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  const fields = layers[name][1].split(',')
  return (
    valid(id) &&
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length < layers[name][2] &&
    (name !== 'sites' || d.features.length === 1) &&
    d.features.every(
      (f) =>
        f?.attributes?.GPIN === id &&
        Object.keys(f.attributes).length === fields.length &&
        fields.every((k) => Object.hasOwn(f.attributes, k)),
    )
  )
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
// coerced numbers or master parcel identifiers.
export async function assemble({ dataset, sources, tools, emit }) {
  if (dataset.id !== 'events') throw Error('INVALID_DATASET')
  const selected = names
  const records = new Map()
  for (const name of selected) {
    for (const input of sources[name]) {
      const [c] = input.captures
      const where = c?.request?.multiValueQueryString?.where?.[0]
      const id = /^GPIN='([0-9]{14})'$/.exec(where)?.[1]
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
        const dates = data.features.map((f) => f.attributes.Sales_Date)
        if (!dates.every(Number.isSafeInteger) || new Set(dates).size !== dates.length)
          throw Error('AMBIGUOUS_TRANSFER')
        row.dates = dates.sort((a, b) => a - b)
      }
    }
  }
  for (const [id, row] of records) {
    if (selected.some((name) => !row[name])) throw Error('MISSING_LAYER')
    const keys = row.dates.length ? row.dates.map((date) => id + '_' + date) : [id]
    for (const record_key of keys)
      await emit({
        record_key,
        parcel: { parcel_identifier: id },
        captures: selected.map((name) => ({ name, from: row[name] })),
      })
  }
}
