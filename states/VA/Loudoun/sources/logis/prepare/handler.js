// Loudoun County, Virginia, Office of Mapping and Geographic Information.
const validPin = (x) => typeof x === 'string' && /^(?!0+$)\d{12}$/.test(x)
const clean = (x) => x?.trim().toUpperCase().replace(/\s+/g, ' ') || ''
const bad =
  /\b(?:TEST|UNKNOWN|NONE|NULL|N A|NA|UNK|NOT KNOWN|NOT APPLICABLE|NOT AVAILABLE|NOT ASSIGNED|NO NAME|NO STREET|NO ADDRESS|NO SITUS|REDACTED|ADDRESS|TBD|T B D|TBA|MULTIPLE|VARIOUS|VACANT|UNAVAILABLE|UNNAMED|UNADDRESSED|UNASSIGNED|UNDETERMINED|UNDEFINED|MISSING|PENDING|PO BOX|P O BOX|X+)\b/
const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function situs(line, zip, city = null, town = null) {
  const street = clean(line)
  const marked = street.match(
    / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const parts = (marked ? street.slice(0, marked.index) : street).split(' ')
  const number = parts.shift()
  const pre = dir.test(parts[0]) && parts.length > 2 ? parts.shift() : null
  const post = dir.test(parts.at(-1)) && parts.length > 2 ? parts.pop() : null
  const suffix = parts.pop()
  const type =
    'Aly Ave Blvd Bnd Cir Cmn Ct Cv Dr Fwy Gln Grv Hwy Ln Loop Mews Ml Park Pass Path Pike Pkwy Pl Plz Pt Rd Rdg Row Run Sq St Ter Trce Trl Tpke Vis Vw Walk Way Xing'
      .split(' ')
      .find((s) => s.toUpperCase() === suffix)
  const name = parts.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^([A-Z0-9][A-Z0-9'-]*)( [A-Z0-9][A-Z0-9'-]*)*$/.test(name) ||
    /\b(?:UNIT|SUITE|APT|STE|BLDG|LOT|PARCEL|N|E|W|S|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    bad.test(street) ||
    (marked && /^(?:0+|UNIT|SUITE|APT|STE)$/.test(marked[1])) ||
    [city, town].some(
      (x) => x != null && (!/^[A-Z][A-Z '-]+$/.test(x) || bad.test(x)),
    ) ||
    !/^201\d\d(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or ambiguous Loudoun situs')
  const site = {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: marked?.[1] || null,
    city_name: city,
    county_name: 'Loudoun',
    state_code: 'VA',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    country_code: 'US',
    route_number: null,
  }
  if (town) site.municipality_name = town
  return site
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete GIS response')
  return data.features.map((f) => f.attributes)
}
const url =
  'https://logis.loudoun.gov/gis/rest/services/COL/LMIS_ParcelsPlatfile/MapServer/0/query'
const query = (id) => ({
  where: ["VPC_PARCEL_KEY='" + id + "'"],
  outFields: ['*'],
  f: ['json'],
  returnGeometry: ['true'],
  outSR: ['4326'],
})
function parcel(data, id) {
  const rows = features(data),
    a = rows[0]
  if (
    !validPin(id) ||
    rows.length !== 1 ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.VPC_PARCEL_KEY?.trim() !== id
  )
    throw Error('Missing or conflicting PIN')
  const place = /^([A-Z][A-Z '-]+) VA (201\d\d(?:-\d{4})?)$/.exec(
    clean(a.VPC_PRI_CTYST),
  )
  if (!place) throw Error('Missing or conflicting property city, state or ZIP')
  const site = situs(a.VPC_PRI_STR_ADDR, place[2], place[1])
  if (
    !site.unit_identifier &&
    (!id.endsWith('000') ||
      /\bCONDO(?:MINIUM)?S?\b/.test(clean(a.PA_SUBD_NAME)))
  )
    throw Error('Unresolved unit')
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (ring) =>
        ring.length < 4 ||
        ring[0].join() !== ring.at(-1).join() ||
        ring.some(
          ([x, y]) =>
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            x < -77.98 ||
            x > -77.29 ||
            y < 38.8 ||
            y > 39.35,
        ),
    )
  )
    throw Error('Invalid Loudoun polygon')
  if (
    a.PA_LEGAL_SQFT != null &&
    (!Number.isFinite(a.PA_LEGAL_SQFT) || a.PA_LEGAL_SQFT < 0)
  )
    throw Error('Invalid legal area')
  return { site, a, rings }
}
async function acquireParcel({ input, tools, params }) {
  const id = input?.parcel_id
  if (
    !validPin(id) ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a 12-digit parcel_id string')
  const r = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (r.status !== 200) throw Error('Loudoun parcel HTTP ' + r.status)
  parcel(r.json(), id)
  await tools.capture.save('parcel', r)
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
