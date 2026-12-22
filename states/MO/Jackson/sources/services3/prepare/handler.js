const url =
  'https://services3.arcgis.com/4LOAHoFXfea6Y3Et/arcgis/rest/services/Parcel_Information/FeatureServer/1/query'
// Request parcel and assessment fields explicitly to exclude GIS editor accounts.
const parcelFields = [
  'OBJECTID',
  'Name',
  'ParcelSubtype',
  'CreatedByRecord',
  'RetiredByRecord',
  'StatedArea',
  'StatedAreaUnit',
  'CalculatedArea',
  'MiscloseRatio',
  'MiscloseDistance',
  'IsSeed',
  'create_date',
  'last_edited_date',
  'GlobalID',
  'PropertyID',
  'parcel_id',
  'FloorDesignator',
  'ZDesignator',
  'FloorName',
  'InstrumentNo',
  'CartogNote',
  'CloakedParcel',
  'Counter',
  'VALIDATIONSTATUS',
  'CID',
  'TDD',
  'TIFproject',
  'TIFdistrict',
  'School',
  'TCA',
  'RecordName',
  'SquareFootage',
  'Fire',
  'Water',
  'created_date',
  'Status',
  'Acres',
  'LIBRARY',
  'PID',
  'NID',
  'X',
  'Y',
  'RetiredRecord',
  'Direction',
  'OBJECTID_1',
  'PARID',
  'PARCEL_ADDRESS',
  'TAXYR',
  'OWNER_NAMES',
  'HIDENAME',
  'OWNER_ADDRESS',
  'LUC',
  'LUC_DESC',
  'TAXDIST',
  'LEGDESC',
  'ACRES_1',
  'RMBED',
  'SFLA',
  'FULL_BATH',
  'HALF_BATH',
  'CDU',
  'GRADE',
  'YRBLT',
  'EFFYR',
  'YRREMOD',
  'MKTVAL',
  'TAXVAL',
  'ASDVAL',
  'TOT_RES',
  'EXCODES',
  'PARCEL_HASH',
  'Shape__Area',
  'Shape__Length',
]
const where = (id) => "PARID='" + id + "'"
function check(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected a single complete Jackson parcel')
  const a = data.features[0].attributes
  if (
    !a ||
    a.PARID !== id ||
    a.parcel_id !== id ||
    a.Name?.replaceAll('-', '') !== id
  )
    throw Error('Parcel identifiers disagree')
  if (Object.keys(a).some((field) => !parcelFields.includes(field)))
    throw Error('Unexpected Jackson parcel field')
  if (
    a.CloakedParcel !== 0 ||
    a.HIDENAME !== 'N' ||
    a.RetiredByRecord ||
    a.RetiredRecord ||
    a.IsSeed
  )
    throw Error('Restricted or inactive parcel')
  if (!a.PARCEL_ADDRESS?.trim()) throw Error('No property address')
  return a
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{17}$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a 17-digit parcel_id string is accepted')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where(input.parcel_id)],
      outFields: [parcelFields.join(',')],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200)
    throw Error('Jackson County HTTP ' + response.status)
  check(response.json(), input.parcel_id)
  await tools.capture.save('source', response)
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
