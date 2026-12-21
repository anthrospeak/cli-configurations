// State of Colorado OIT public parcels, Elbert County. No resale.
const url='https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query'
const county="countyFips IN ('039','39')"
const valid = id => typeof id==='string' && /^[1-9]\d{9}$/.test(id)
function one(data) {
  const a=data.features?.[0]?.attributes
  if (data.error || data.exceededTransferLimit || data.features?.length!==1 ||
      !valid(a?.parcel_id) || !['39','039'].includes(a.countyFips) || a.countyName!=='Elbert' ||
      a.sharing!=='Public' || !a.situsAdd || !a.sitAddCty) throw Error('Expected one public Elbert parcel with situs')
  return a
}
function query(id) {
  return {where:[county+" AND parcel_id='"+id+"'"],outFields:['*'],returnGeometry:['true'],outSR:['4326'],f:['json']}
}
// The snapshot does not identify instruments. Suppress possible shared consideration.
function countQuery(a) {
  if (!a.salePrice || a.salePrice==='0' || !a.saleDate) return null
  if (!/^[0-9]+(?:\.\d{1,2})?$/.test(a.salePrice) || !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(a.saleDate))
    throw Error('Unexpected sale format')
  return {where:[county+" AND saleDate='"+a.saleDate+"' AND salePrice='"+a.salePrice+"'"],returnCountOnly:['true'],f:['json']}
}
async function acquireParcel({input,params,tools}){
  if (!input || Array.isArray(input) || Object.keys(input).join()!=='parcel_id' || !valid(input.parcel_id) ||
      Object.keys(params||{}).length) throw Error('Only parcel_id is accepted')
  async function get(name,multiValueQueryString){
    await new Promise(resolve=>setTimeout(resolve,1250))
    const r=await tools.http.request({method:'GET',url,multiValueQueryString})
    if (r.status!==200 || r.json().error) throw Error('Parcel service error '+r.status)
    await tools.capture.save(name,r)
    return r.json()
  }
  const a=one(await get('parcel',query(input.parcel_id)))
  if(a.parcel_id!==input.parcel_id)throw Error('Parcel mismatch')
  const filter=countQuery(a)
  if (filter && !(Number.isInteger((await get('frequency',filter)).count))) throw Error('No sale count')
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
