// Cochise County GIS, Cad_Parcel_TaxInfo. city, state and zip_code belong to the owner.
const url =
  'https://services6.arcgis.com/Yxem0VOcqSy8T6TE/arcgis/rest/services/Cad_Parcel_TaxInfo/FeatureServer/0/query'
const query = (id) => ({
  where: ["apn='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
const valid = (id) => typeof id === 'string' && /^[1-9]\d{7}[A-Z]?$/.test(id)
function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.apn !== id ||
    !/^R\d+$/.test(a.accountno) ||
    !Number.isInteger(a.tax_year) ||
    a.tax_year < 1900 ||
    a.tax_year > new Date().getUTCFullYear() + 1 ||
    !Number.isFinite(a.fcv) ||
    a.fcv < 0
  )
    throw Error('Missing, incomplete or conflicting Cochise assessment')
  return { a, site: address(a.situs_address) }
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const directions = /^(?:[NS][EW]?|[EW])$/
const suffixes = new Map(
  'Aly Ave Blvd Cir Ct Cv Cyn Dr Hwy Ln Loop Pkwy Pl Rd Rdg Sq St Ter Trl Way Walk Xing Pass Path Pt Row'
    .split(' ')
    .map((s) => [s.toUpperCase(), s]),
)
function address(raw, city = null, zip = null, unit = null) {
  let line = clean(raw).replace(/\./g, '')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|MULTIPLE|VARIOUS|TBD|NONE|NULL|VACANT|NO ADDRESS|NO SITUS|N\/A|UNAVAILABLE|NOT ASSIGNED|PO BOX|MISSING)\b/.test(
      line,
    )
  )
    throw Error('Placeholder situs')
  const part = /\s+(?:#\s*|(?:APT|STE|UNIT|SUITE|LOT|SPACE|SPC|BLDG)\s+#?)([A-Z\d-]+)$/.exec(line)
  if (part) {
    if (unit && unit !== part[1]) throw Error('Conflicting units')
    unit = part[1]
    line = line.slice(0, part.index)
  }
  if (
    unit &&
    (!/^[A-Z\d]+(?:-[A-Z\d]+)*$/.test(unit) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|TBD|NULL|0+)$/.test(unit))
  )
    throw Error('Invalid unit')
  const words = line.split(' ')
  const number = words.shift()
  const pre = words.length > 2 && directions.test(words[0]) ? words.shift() : null
  const post = words.length > 2 && directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.get(words.at(-1))
  if (suffix) words.pop()
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|SPC|SPACE|BLDG|BOX|OR|AND)\b/.test(street) ||
    words.some((w) => suffixes.has(w)) ||
    (!suffix && /\d$/.test(street))
  )
    throw Error('Missing or ambiguous property street')
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    county_name: 'Cochise',
    state_code: 'AZ',
    country_code: 'US',
  }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Expected only parcel_id')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  })
  if (response.status !== 200) throw Error('GIS HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('assessment', response)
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
