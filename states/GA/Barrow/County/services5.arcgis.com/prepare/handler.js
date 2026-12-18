const base =
  'https://services5.arcgis.com/OVFGXfRTCVcPwl55/arcgis/rest/services/BarrowParcelswOwner_Project/FeatureServer/'
export async function fetch({ input, params = {}, tools }) {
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
    const response = await tools.http.request({
      method: 'GET',
      url: base + layer + '/query',
      multiValueQueryString: {
        where: [field + "='" + id + "'"],
        outFields: ['*'],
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
