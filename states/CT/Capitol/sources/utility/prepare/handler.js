const url =
  'https://utility.arcgis.com/usrsvcs/servers/8b4937b538f14e838c08ed86838c493b/rest/services/OpenData_Community/MapServer/42/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const bad =
  /\b(?:N\/A|NONE|NULL|UNASSIGNED|UNK|UNKNOWN|NA|VACANT|UNNAMED|VARIOUS|MULTIPLE|NOT AVAILABLE|NO ADDRESS|NO STREET|TBD|UNAVAILABLE|PENDING|UNDETERMINED|NOT ASSIGNED|NOT APPLICABLE|UNDEFINED|NO NAME|PO BOX|TEST)\b/
function address(line, place, postal, unit) {
  let street = clean(line),
    city = clean(place),
    zip = clean(postal),
    u = clean(unit)
  if (
    bad.test(street + ' ' + city + ' ' + u) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^06\d{3}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Invalid property address')
  const extra = street.match(
    / (?:APT\.? *#? *|UNIT *#? *|SUITE *#? *|STE *#? *|# *)([A-Z0-9-]+)$/,
  )
  if (extra) {
    if (u && u !== extra[1]) throw Error('Unit conflict')
    u = extra[1]
    street = street.slice(0, -extra[0].length)
  }
  if (
    u &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
      /^0+$|^(?:APT|UNIT|SUITE|REAR|STE)$/.test(u))
  )
    throw Error('Invalid unit')
  const tokens = street.replace(/\./g, '').split(' '),
    number = tokens.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AV: 'Ave',
    AVE: 'Ave',
    AVENUE: 'Ave',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CT: 'Ct',
    COURT: 'Ct',
    PL: 'Pl',
    PLACE: 'Pl',
    TER: 'Ter',
    TERRACE: 'Ter',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    WAY: 'Way',
    PKWY: 'Pkwy',
    PARKWAY: 'Pkwy',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    TPKE: 'Tpke',
    TURNPIKE: 'Tpke',
    TRL: 'Trl',
    TRAIL: 'Trl',
    SQ: 'Sq',
    SQUARE: 'Sq',
    EXT: 'Ext',
    PATH: 'Path',
    PIKE: 'Pike',
  }[tokens.pop()]
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|FLOOR|BLDG|REAR|LOT|ST|RD|AVE|DR|LN|CT)\b/.test(
      name,
    )
  )
    throw Error('Missing or ambiguous site')
  return {
    country_code: 'US',
    county_name: 'Capitol Planning Region',
    state_code: 'CT',
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
  }
}

// City of Hartford, Parcels with Property Owners (map layer 42).
function query(id) {
  if (typeof id !== 'string' || !/^\d{9}$/.test(id) || !/[1-9]/.test(id))
    throw Error('Expected Hartford parcel number')
  return {
    where: ["PARCELNUMBER='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function count(j) {
  if (
    j.error ||
    j.exceededTransferLimit ||
    !Number.isSafeInteger(j.count) ||
    j.count < 1
  )
    throw Error('Invalid allocation response')
  return j.count
}
function parse(j, id) {
  if (
    j.error ||
    j.exceededTransferLimit ||
    !Array.isArray(j.features) ||
    j.features.length !== 1
  )
    throw Error('Missing or ambiguous city parcel')
  const a = j.features[0].attributes
  if (
    a.CODE !== 'PIN' ||
    a.GIS_PIN !== id ||
    a.PARCELNUMBER !== id ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    a.CardNumber !== 1 ||
    clean(a.StreetNumberTo) ||
    !clean(a.StreetNumberFrom) ||
    !clean(a.StreetName)
  )
    throw Error('Conflicting or ambiguous city parcel')
  // City, State and Zip10 belong to the owner mailing block.
  const site = address(
    a.StreetNumberFrom + ' ' + a.StreetName,
    null,
    null,
    a.CondoNumber,
  )
  const use = clean(a.LUCDescription)
  if (
    !/^RESIDENTIAL /.test(use) ||
    (/CONDO/.test(use) && !site.unit_identifier) ||
    !(
      a.YearBuilt >= 1600 &&
      a.YearBuilt <= 2100 &&
      Number.isInteger(a.YearBuilt)
    )
  )
    throw Error('Expected residential building or identified unit')
  const prop = {
    parcel_identifier: a.PARCELNUMBER,
    property_type: site.unit_identifier ? 'Unit' : 'Building',
    property_usage_type: 'Residential',
    property_structure_built_year: a.YearBuilt,
    property_legal_description_text: null,
  }
  if (clean(a.Zoning) && !bad.test(clean(a.Zoning)))
    prop.zoning = clean(a.Zoning)
  if (Number.isSafeInteger(a.LivingUnits) && a.LivingUnits > 0)
    prop.number_of_units = a.LivingUnits
  if (a.BldgType === 'RowTownhouse') prop.structure_form = 'TownhouseRowhouse'
  if (/CONDO/.test(use)) prop.ownership_estate_type = 'Condominium'
  const sales = []
  if (a.LastSaleDate != null) {
    if (!Number.isSafeInteger(a.LastSaleDate) || a.LastSaleDate % 86400000)
      throw Error('Invalid transfer date')
    const iso = new Date(a.LastSaleDate).toISOString().slice(0, 10),
      price = a.LastSalePrice
    if (
      iso < '1700' ||
      iso > '2100' ||
      ['1899-12-30', '1899-12-31', '1900-01-01', '1970-01-01'].includes(iso)
    )
      throw Error('Invalid transfer date')
    if (price != null && (!Number.isFinite(price) || price < 0))
      throw Error('Invalid sale price')
    let filter
    const ref = clean(a.LegalRef).match(/^(\d+)[ \/-](\d+)$/)
    const deed =
      ref && +ref[1] && +ref[2] ? { book: ref[1], page: ref[2] } : null
    if (
      price > 1 &&
      !/MULTI|ASSEMBL|BULK|PACKAGE|PORTFOLIO/.test(clean(a.LastSalecode))
    ) {
      const clauses = [
        "(LastSaleDate=DATE '" + iso + "' AND LastSalePrice=" + price + ')',
      ]
      if (deed)
        clauses.push(
          'LegalRef IN (' +
            [' ', '-', '/']
              .map((s) => "'" + ref[1] + s + ref[2] + "'")
              .join(',') +
            ')',
        )
      filter = {
        where: [clauses.join(' OR ')],
        returnCountOnly: ['true'],
        f: ['json'],
      }
    }
    sales.push({ iso, price, filter, deed })
  }
  return { site, prop, sales, a }
}

async function get(tools, q) {
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: q,
  })
  if (reply.status !== 200) throw Error('HTTP ' + reply.status)
  return reply
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is accepted')
  const id = input.parcel_id
  const reply = await get(tools, query(id))
  const { sales } = parse(reply.json(), id)
  await tools.capture.save('source', reply)
  for (const [i, s] of sales.entries()) {
    if (!s.filter) continue
    const result = await get(tools, s.filter)
    count(result.json())
    await tools.capture.save('allocation' + i, result)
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
