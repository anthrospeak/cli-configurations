const pin = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id)
// The county already joins these address points to parcel assessments.
// Require one site and agreement between the two NCPIN columns.
const fields =
  'NCPIN,NCPIN_1,PID,Address,House_No,House_Sub,Apt,Street_Nam,Street_Ext,Dir,AddrCity,AddrZip,FullPropAddress,LegalDesc,ZoningInfo,TotalCalcAcres,LandValue,BuildingValue,ObxfValue,AssessedValue,MarketValue'.split(
    ',',
  )
function request(id) {
  return {
    url: 'https://gis.caldwellcountync.org/arcgis/rest/services/OpenGov/OpenGov/MapServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["NCPIN_1='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.NCPIN === id &&
    a.NCPIN_1 === id &&
    typeof a.PID === 'string' &&
    /^[A-Z0-9][A-Z0-9 -]*$/.test(a.PID) &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !pin(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR')
  const result = await tools.http.request(request(id))
  if (result.status !== 200 || !exact(result.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE')
  await tools.capture.save('parcel', result)
}
