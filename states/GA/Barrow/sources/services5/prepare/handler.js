const base =
  'https://services5.arcgis.com/OVFGXfRTCVcPwl55/arcgis/rest/services/BarrowParcelswOwner_Project/FeatureServer/'
// Request parcel evidence explicitly. Keep staff accounts and emergency tracking IDs out of captures.
const fields = {
  situs: [
    'OBJECTID,DateUpdate,Effective,Expire,Country,State,County,AddCode,Inc_Muni',
    'Uninc_Comm,Nbrhd_Comm,AddNum_Pre,Add_Number,AddNum_Suf,St_PreMod,St_PreDir',
    'St_PreTyp,St_PreSep,St_Name,St_PosTyp,St_PosDir,St_PosMod,Post_Comm,Post_Code',
    'Building,Floor,Unit,Room,Seat,Addtl_Loc,LandmkName,Place_Type,Placement,Long,Lat',
    'StrFullNam,StrFullAdd,Source,UnitType,Parcel_ID,Unique_ID,Place_Name',
  ].join(','),
  parcel: [
    'OBJECTID,Parcel_no,Map_no,REALKEY,PARCEL_NO_1,LASTNAME,ADDRESS1,ADDRESS2,ADDRESS3',
    'CITY,STATE,ZIP,Shape__Area,Shape__Length',
  ].join(','),
  zoning: [
    'OBJECTID,Parcel_no,Zone,Case_No,Link,ReZone_Act,ReZone_Dat,Setbacks',
    'Zone_Descr,Principal_,Shape_Leng,Shape__Area,Shape__Length',
  ].join(','),
}

async function acquireParcel({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params).length ||
    typeof input.parcel_id !== 'string'
  )
    throw Error('Use only parcel_id as text')
  const m = /^([A-Z0-9]{2,6}) +([A-Z0-9]{2,8}(?:\.\d+)?)$/.exec(input.parcel_id.trim().toUpperCase())
  if (!m) throw Error('Invalid Barrow parcel')
  const id = m[1].padEnd(7, ' ') + m[2]
  for (const [name, layer, field] of [
    ['situs', 0, 'Parcel_ID'],
    ['parcel', 1, 'Parcel_no'],
    ['zoning', 14, 'Parcel_no'],
  ]) {
    const expected = new Set(fields[name].split(','))
    const response = await tools.http.request({
      method: 'GET',
      url: base + layer + '/query',
      multiValueQueryString: {
        where: [field + "='" + id + "'"],
        outFields: [fields[name]],
        outSR: ['4326'],
        returnGeometry: [String(layer !== 14)],
        f: ['json'],
      },
    })
    if (response.status !== 200) throw Error('County GIS HTTP ' + response.status)
    const data = response.json(),
      a = data.features?.[0]?.attributes
    if (
      data.error ||
      data.exceededTransferLimit ||
      data.features?.length !== 1 ||
      a?.[field] !== id ||
      Object.keys(a).length !== expected.size ||
      Object.keys(a).some((key) => !expected.has(key)) ||
      !Array.isArray(data.fields) ||
      data.fields.some((column) => !expected.has(column.name)) ||
      (layer === 1 && (a.PARCEL_NO_1 !== id || a.Map_no.trim() !== m[1]))
    )
      throw Error('Missing, conflicting or ambiguous ' + name)
    if (
      layer === 0 &&
      (!a.StrFullAdd?.trim() ||
        !(a.Add_Number > 0) ||
        !a.St_Name?.trim() ||
        !a.Post_Comm?.trim() ||
        a.County !== 'Barrow' ||
        a.State !== 'GA')
    )
      throw Error('Invalid site address')
    await tools.capture.save(name, response)
  }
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
