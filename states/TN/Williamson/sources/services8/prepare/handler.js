const layer =
  'https://services8.arcgis.com/hkhKI6Qq7rjvBjZU/arcgis/rest/services/CountyMap_gdb/FeatureServer/4/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const where = (id) => 'lrsn=' + id
function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one Williamson parcel')
  const p = data.features[0].attributes
  if (
    !Number.isSafeInteger(p?.lrsn) ||
    String(p.lrsn) !== id ||
    p.county !== '094' ||
    p.COUNTYID !== '094' ||
    !/^\d{3}[A-Z ] [A-Z ] \d{5}$/.test(p.GISLINK) ||
    !p.parcel_id?.startsWith(p.GISLINK) ||
    p.Name !== p.parcel_id ||
    !/^[ A-Z]\d{5}\d{3}[A-Z]?$/.test(p.parcel_id.slice(12)) ||
    p.parcel_id.slice(18) !== p.GISLINK.slice(0, 4).trim()
  )
    throw Error('Parcel, map or county conflict')
  const site = /^([1-9]\d*[A-Z]?) (.+)$/.exec(clean(p.SITUS))
  if (
    !site ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|NO ADDRESS|NOT ASSIGNED|NONE|NULL|N\/A|NA|TBD|UNNAMED|PENDING|VACANT|TEST|MULTIPLE PARCELS|VARIOUS ADDRESSES|UNAVAILABLE|WITHHELD|REDACTED|INVALID|LOT|BOX|BLDG)\b/.test(
      site[2],
    ) ||
    /(?:#|UNIT |STE |APT |SUITE )\s*(?:0+|UNKNOWN|NONE|UNK|TBD|NULL|NA)$/.test(site[2])
  )
    throw Error('Missing or ambiguous situs')
  if (p.parcel_id[12] === 'C' && !/ (?:# ?|UNIT |STE |APT |SUITE )[A-Z0-9-]+$/.test(site[2]))
    throw Error('No explicit unit on condominium parcel')
  return { p, number: site[1], road: site[2] }
}

async function acquireParcel({ input, tools, params = {}, ...other }) {
  if (
    Object.keys(other).length ||
    Object.keys(params).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    !valid(input.parcel_id)
  )
    throw Error('Expected only a string parcel_id (LRSN)')
  const reply = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: [where(input.parcel_id)],
      outFields: ['*'],
      outSR: ['4326'],
      returnGeometry: ['true'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Parcel HTTP ' + reply.status)
  parcel(reply.json(), input.parcel_id)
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
