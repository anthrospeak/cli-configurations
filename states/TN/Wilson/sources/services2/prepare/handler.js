const layer =
  'https://services2.arcgis.com/0lW6bjFI0RIjy5uB/arcgis/rest/services/Wilson_Parcels/FeatureServer/0/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelId = /^095(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/
const query = (id) => "GISLINK = '" + id + "'"
function parcel(data, id) {
  if (
    typeof id !== 'string' ||
    !parcelId.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw Error('Expected one unique Wilson CAMA account')
  const p = data.features[0].attributes
  if (
    p?.GISLINK !== id ||
    p.COUNTY_ID !== 95 ||
    p.GISLINK_1 !== id ||
    clean(p.GISLINK2) ||
    clean(p.GROUP_LETT) !== clean(p.GP) ||
    p.PARCELWP_1 !== p.PARCELWP ||
    clean(p.SI) ||
    p.UNLISTOWN !== 'N' ||
    p.UNLISTJAN1 !== 'N' ||
    p.COUNTY !== 'WILSON' ||
    p.JUR !== '095' ||
    p.PARID !== id.slice(3) + ' 000' ||
    p.PARCELID !== '095 ' + p.PARID + ' ' + p.TAXYR ||
    clean(p.CMAP) !== id.slice(3, 7).trim() || // MAP can name the base sheet alone. An explicit suffix must agree.
    ![clean(p.CMAP), id.slice(3, 6)].includes(clean(p.MAP)) ||
    clean(p.ID) !== clean([p.CMAP, p.GP, p.PARCELWP].join(' ')) ||
    clean(p.GP) !== id[8].trim() ||
    p.PARCEL !== id.slice(-5) ||
    p.PARCELWP !== id.slice(-5, -2) + '.' + id.slice(-2) ||
    !Number.isInteger(p.TAXYR) ||
    p.TAXYR < 1900 ||
    p.TAXYR > new Date().getUTCFullYear() + 1
  )
    throw Error('Wilson parcel or roll conflict')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(clean(p.ST_NUM)) ||
    !clean(p.STREET) ||
    /^9{5,}/.test(clean(p.ST_NUM)) ||
    /\b(?:REDACTED|UNLOCATED|MULTIPLE|VARIOUS|NONAME|NO NAME|NO STREET|X+|NOT PROVIDED)\b/.test(clean(p.STREET)) ||
    clean(p.ADDRESS) !== clean(p.STREET) + ' ' + clean(p.ST_NUM) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|TBA|UNNAMED|VACANT|NO ADDRESS|NOT ASSIGNED|N\/A|INVALID|TEST|UNDETERMINED|UNADDRESSED|NA|UNDEFINED|NOT AVAILABLE|PLACEHOLDER|TBC|PENDING|UNDEVELOPED)\b/.test(
      clean(p.STREET),
    )
  )
    throw Error('Missing or conflicting CAMA situs')
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !rings?.length ||
    rings.some(
      (ring) =>
        ring.length < 4 ||
        ring[0].join() !== ring.at(-1).join() ||
        ring.some(
          ([x, y]) =>
            !(
              Number.isFinite(x) &&
              Number.isFinite(y) &&
              x > -86.61 &&
              x < -85.99 &&
              y > 35.94 &&
              y < 36.39
            ),
        ),
    )
  )
    throw Error('Missing or conflicting parcel geometry')
  return p
}
async function acquireParcel({ input, tools, params = {}, ...extra }) {
  if (
    Object.keys(extra).length ||
    Object.keys(params).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !parcelId.test(input.parcel_id)
  )
    throw Error('Use only the exact 15-character Wilson parcel_id (GISLINK)')
  const response = await tools.http.request({
    method: 'GET',
    url: layer,
    multiValueQueryString: {
      where: [query(input.parcel_id)],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('CAMA HTTP ' + response.status)
  parcel(response.json(), input.parcel_id)
  await tools.capture.save('cama', response)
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
