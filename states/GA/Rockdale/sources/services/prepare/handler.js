const url = 'https://services.arcgis.com/Tbke9ca9DhtF4VIx/arcgis/rest/services/Rockdale_County_Parcels/FeatureServer/38/query'

// The layer also contains utility customer and location IDs. Request only parcel evidence.
const fields = `
  OBJECTID_1 OBJECTID PARCEL_NO Ma3 Ad1 Se2 Pa4 Map realkey GlobalID
  Address Road_name St_Type BOA_Addres ZiipCode Parcel_Cit subdiv CensusTrac
  Acreage Calc_Ac Yr_Built Valuation Fair_Marke tax_Dist tax_DESCR Tax_Year
  County_Zon City_Zonin County_Lan City_Land_ County_Z_1 City_Zon_1 City_Zon_2
  Composite_ Composite1 Sec_Cnty_Z Sec_Cnty_L Tert_Cnty_ Quat_Cnty_ Tert_Cnty1
  Sec_City_Z Sec_City_L Sec_Compos Tert_Compo Quat_Cnty1 Tert_City_ Tert_City1
  Municipal Annexation CdeEnfZone RC_Owned Conservati Agricultur FLUM_Chang
  Vacant Imps IBCC_Occ_C Urban_Vill Moratorium Streetligh StreetLi_1
  Point_X Point_Y Longitude Latitude Shape__Area Shape__Length
`.trim().split(/\s+/)

function publicParcel(data) {
  const attributes = data.features?.[0]?.attributes
  const restricted = /\b(?:confidential|suppress(?:ed)?|withheld|redacted|protected|restricted|exempt from disclosure|do not (?:publish|display|disclose)|non[- ]?public|masked)\b/i
  const names = new Set(data.fields?.map(field => field.name))
  return attributes && Object.keys(attributes).length === fields.length &&
    data.fields?.length === fields.length && fields.every(key =>
      names.has(key) && Object.hasOwn(attributes, key) && !restricted.test(attributes[key]))
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || Object.keys(params || {}).length ||
      typeof input.parcel_id !== 'string' || !/^[0-9A-Z]{10}$/.test(input.parcel_id))
    throw Error('Expected only a ten-character Rockdale parcel_id')

  const reply = await tools.http.request({
    method: 'GET', url,
    multiValueQueryString: {
      where: ["PARCEL_NO='" + input.parcel_id + "'"],
      outFields: [fields.join(',')], returnGeometry: ['true'], outSR: ['4326'], f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Parcel service HTTP ' + reply.status)
  const data = reply.json()
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      data.features[0].attributes?.PARCEL_NO !== input.parcel_id)
    throw Error('Missing, ambiguous or mismatched Rockdale parcel')
  if (!publicParcel(data)) throw Error('Restricted or unexpected parcel fields')
  await tools.capture.save('parcel', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
