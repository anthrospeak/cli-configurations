const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function address(raw) {
  const line = clean(raw)
  if (
    typeof raw !== 'string' ||
    /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR)\b/.test(
      line,
    )
  )
    throw Error('Missing or ambiguous situs')
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BOX)\b/.test(name) ||
    /^(?:0+|-+)$/.test(unit?.[1])
  )
    throw Error('Invalid street, number or unit')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Lincoln',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
const root = 'https://gis.lincolncountync.gov/server/rest/services/Tax/'
const main = 'Server_TaxParcelViewerSP/MapServer/0'
const validPin = (x) => typeof x === 'string' && /^[1-9]\d{9}(?:\d{3})?$/.test(x)
function spec(path, where, count = false) {
  return {
    method: 'GET',
    url: root + path + '/query',
    multiValueQueryString: {
      where: [where],
      f: ['json'],
      ...(count
        ? { returnCountOnly: ['true'] }
        : { outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'] }),
    },
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete GIS results')
  return data.features.map((f) => f.attributes)
}
async function load(id, read) {
  const filter = "PIN = '" + id + "'"
  const data = await read('parcel', spec(main, filter))
  const list = rows(data),
    p = list[0]
  if (
    list.length !== 1 ||
    p.PIN !== id ||
    !/^(?!0+$)\d{5,6}$/.test(p.AKPAR_) ||
    p.PARCELID !== p.AKPAR_ ||
    p.SUBPAR !== 'No' ||
    !['YES', 'NO'].includes(p.VACANT)
  )
    throw Error('Missing, ambiguous or conflicting parcel')
  const site = address(p.PHYSICALADDR)
  if (String(p.STREETNUM) !== site.street_number || clean(p.STREETNAME) !== site.street_name)
    throw Error('Conflicting property address')
  const result = { p, site, data }
  // The card's Sales History table also contains conversion, split and combination events.
  const table = 'LandReport/MapServer/13'
  const history = rows(await read('history', spec(table, filter)))
  result.sales = []
  for (const a of history) {
    if (a.PIN !== id || a.AMPAR !== p.AKPAR_ || a.AKPAR_ !== p.AKPAR_)
      throw Error('Conflicting sales parcel')
    if (/^(CNV|CVT|SPL|CMB)$/.test(a.AMSALI)) continue
    const date = String(a.AMDTSL).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
    if (
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      date <= '1900-01-01' ||
      date >= '2100-01-01' ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw Error('Invalid transfer date')
    const facts = { ownership_transfer_date: date }
    const book = clean(a.AMDBOK),
      page = clean(a.AMDPGE)
    let proof
    // Count references to this deed in the same sales table, without loading other parcels.
    if (
      a.AMSLAM > 0 &&
      Number.isFinite(a.AMSLAM) &&
      [book, page].every((x) => /^[1-9]\d*$/.test(x)) &&
      !/MULTI|MULTIPLE|PARCELS|TRACTS/.test(clean(a.AMDNAM))
    ) {
      proof = 'references' + (result.sales.length + 1)
      const refs = await read(
        proof,
        spec(table, "AMDBOK = '" + book + "' AND AMDPGE = '" + page + "'", true),
      )
      if (
        refs.error ||
        refs.exceededTransferLimit ||
        !Number.isSafeInteger(refs.count) ||
        refs.count < 1
      )
        throw Error('Invalid deed count')
      if (refs.count === 1) facts.purchase_price_amount = a.AMSLAM
    }
    result.sales.push({ a, book, page, facts, proof })
  }
  result.sales.sort((x, y) => y.a.AMDTSL - x.a.AMDTSL)
  if (!result.sales.length) throw Error('No supported ownership transfer')
  return result
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !validPin(input.parcel_id)
  )
    throw Error('Expected Lincoln PIN as parcel_id only')
  await load(input.parcel_id, async (name, request) => {
    const response = await tools.http.request(request)
    if (response.status !== 200) throw Error('Lincoln GIS HTTP ' + response.status)
    const data = response.json()
    await tools.capture.save(name, response)
    return data
  })
}
