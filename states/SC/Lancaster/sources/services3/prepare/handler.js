const url =
  'https://services3.arcgis.com/rJcpRneDUBgTeCT3/ArcGIS/rest/services/SDE_County_Parcels_Patriot_View/FeatureServer/0/query'

// Request only the reviewed parcel fields, excluding account and occupancy data.
const parcelFields = [
  'OBJECTID,OBJECTID_1,ParcelID,StreetNum,AltStreetNum,StreetName,CondoUnit',
  'CondoComplex,Owner1,Owner2,Owner3,BillingAddress,BillingAddress2,City',
  'State,Zip,Zone1,Floodhazard,Census,Utility1,Utility2,Utility3,Traffic,LUC',
  'YearBuilt,EffYearBuilt,TotalAcres,GrossBldArea,BuildType,BuildType2',
  'BuildType3,FinArea,NumofBuilding,StoryHeight,RentalLivUnits,Rooms',
  'Bedrooms,FullBaths,HalBbaths,OtherFixtures,BathRating,Kitchens',
  'KitchenRating,Fireplaces,WSflues,SolarHotWater,CentralVac,HeatType',
  'HeatFuel,PercentAC,BasementArea,FinBasementArea,RoofType,RoofCover',
  'ExtWall,IntWall,AttachedGarage,DetachedGarage,BasementGarage,Pool,Frame',
  'Floor,BaseYear,Grade,Cond,LegalReference,LegalRefDate,SalePrice,NAL',
  'Grantor,PrevLegalReference,PrevLegalRefDate,PrevSalePrice,PrevNAL',
  'PrevGrantor,TotalLandValue,TotalYardItemValue,TotalBuildingBalue',
  'TotalValue,GISLink,NBC,LUCDescription,LegalDescription,CSZ,Location',
  'Location2,Location3,LastInspectionDate,PIN,Shape__Area,Shape__Length',
].join(',')
const validId = (id) =>
  typeof id === 'string' &&
  /^(?!0000-)\d{4}[A-Z]?-[A-Z0-9]{2}-\d{3}\.\d{2}$/.test(id)
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one Lancaster parcel in WGS84')
  const feature = data.features[0],
    p = feature.attributes
  if (p.PIN !== id || p.ParcelID !== id)
    throw Error('Inconsistent Lancaster parcel identifiers')
  const allowed = new Set(parcelFields.split(','))
  if (
    Object.keys(p).some((field) => !allowed.has(field)) ||
    data.fields?.some((field) => !allowed.has(field.name))
  )
    throw Error('Unexpected Lancaster parcel fields')
  const restricted = /\b(?:CONFIDENTIAL(?:ITY)?|PROTECTED|REDACTED|RESTRICTED|SUPPRESS(?:ED|ION)?|WITHHELD|MASKED|UNDISCLOSED|EXEMPT|DO NOT (?:DISPLAY|PUBLISH|RELEASE)|PRIVATE|PRIVACY|SEALED|HIDDEN|XXX+)\b|\*{3,}/i
  if (Object.values(p).some((value) => typeof value === 'string' && restricted.test(value)))
    throw Error('Restricted Lancaster parcel')
  return feature
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !validId(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id in full Lancaster PIN format')
  const id = input.parcel_id
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
      outFields: [parcelFields],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Parcel service HTTP ' + reply.status)
  parcel(reply.json(), id)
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
