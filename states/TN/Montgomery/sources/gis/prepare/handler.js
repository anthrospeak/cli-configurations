const layer = 'https://gis.montgomerytn.gov/gisserver/rest/services/Parcels/MapServer/0/query'
// ParcelNo is the printed map/group/parcel/special-interest number. The numeric
// internal ParcelId changes when the Assessor rolls to another assessment year.
const parcelPattern = /^(\d{3}[A-Z]?) (?:([A-Z]) )?(\d{5}) [A-Z]?\d{3}$/
const linkPattern = /^063\d{3}[A-Z ] [A-Z ] \d{5}$/
function filter(id) {
  if (parcelPattern.test(id)) return "ParcelNo='" + id + "'"
  if (linkPattern.test(id)) return "GISLINK='" + id + "'"
  throw Error('Invalid Montgomery parcel identifier')
}
function cards(data, id) {
  const parts = parcelPattern.exec(data.features?.[0]?.attributes?.ParcelNo)
  if (
    !parts ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw Error('Missing or truncated parcel')
  const rows = data.features.map((f) => f.attributes)
  const p = rows[0]
  const gis = '063' + parts[1].padEnd(4) + ' ' + (parts[2] || ' ') + ' ' + parts[3]
  if (
    !Number.isInteger(p.TotalCards) ||
    rows.length !== p.TotalCards ||
    !Number.isSafeInteger(p.ParcelId) ||
    p.ParcelId <= 0
  )
    throw Error('Incomplete parcel cards')
  const building = new Set(
    'BldgId BldgNo BldgCardNo BldgType BldgTypeDesc YearBuilt EffYearBuilt Decade AssmtClass BldgMktValue BldgFinalValue BldgImgId ImgPath BldgSketchId SketchPath BaseArea TotalAdjArea LivingArea UnfinishedArea GarageArea NoStories NoUnits NoRooms NoBeds NoBaths NoFireplaces ExtraFixtures BathTile CabMillWork Electrical ExteriorWall FloorFinish FloorSystem Foundation GradeFactor HeatAir InteriorFinish PaintDecor PartitionFactor RoofCoverDeck RoofFraming SizeFactor StructuralFrame OBJECTID SpatialID WebUrl'.split(
      ' ',
    ),
  )
  const seen = new Set(),
    numbers = new Set(),
    ids = new Set()
  for (const r of rows) {
    if (
      (linkPattern.test(id) ? r.GISLINK : r.ParcelNo) !== id ||
      r.COUNTY_ID !== 63 ||
      r.RetiredByRecord ||
      [r.GISLINK, r.CAMA_GISLink, r.ParcelPointGISLINK].some((x) => x !== gis) ||
      !r.WebUrl?.includes('?id=' + r.ParcelId + '&card=' + r.BldgCardNo + '&') ||
      seen.has(r.BldgCardNo) ||
      !Number.isInteger(r.BldgCardNo) ||
      r.BldgCardNo > rows.length ||
      r.BldgCardNo < 0 ||
      (r.BldgCardNo === 0 ? rows.length !== 1 || r.BldgId !== 0 : !(r.BldgId > 0))
    )
      throw Error('Invalid parcel identity or card sequence')
    if (numbers.has(r.BldgNo) || ids.has(r.BldgId)) throw Error('Repeated building')
    numbers.add(r.BldgNo)
    ids.add(r.BldgId)
    seen.add(r.BldgCardNo)
    // A parcel has one polygon, assessment, situs and last transfer. Only
    // building columns, the card URL and the joined row key may vary.
    if (Object.keys({ ...p, ...r }).some((k) => !building.has(k) && p[k] !== r[k]))
      throw Error('Conflicting parcel cards')
  }
  return rows.sort((a, b) => a.BldgCardNo - b.BldgCardNo)
}
async function acquireParcel({ input, params, tools, ...extra }) {
  const id = input?.parcel_id
  if (
    Object.keys(extra).length ||
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    typeof id !== 'string'
  )
    throw Error('Expected only the Montgomery ParcelNo or GISLINK as parcel_id')
  const reply = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: [filter(id)],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('GIS HTTP ' + reply.status)
  cards(reply.json(), id)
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
