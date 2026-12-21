const url =
  'https://utility.arcgis.com/usrsvcs/servers/2f8769d75cee41879cbdc82dde37a94c/rest/services/HartfordOpenDataTables/FeatureServer/5/query'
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

// City of Hartford Assessor, recorded sales from 1 October 2020.
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d{3}-\d{3}-\d{3}$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw Error('Expected Hartford parcel number')
  return {
    where: ["ParcelID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    orderByFields: ['SaleDate DESC,OBJECTID DESC'],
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
    !j.features.length
  )
    throw Error('Missing or incomplete city sales')
  let site, prop, account
  const sales = []
  for (const { attributes: a } of j.features) {
    if (
      a.ParcelID !== id ||
      !Number.isSafeInteger(a.PropertyID) ||
      a.PropertyID <= 0 ||
      !Number.isSafeInteger(a.OBJECTID) ||
      a.OBJECTID <= 0 ||
      !Number.isSafeInteger(a.LocationStartNumber) ||
      !Number.isSafeInteger(a.SaleDate) ||
      a.SaleDate % 86400000 ||
      a.SaleDate < Date.parse('2020-10-01')
    )
      throw Error('Conflicting parcel or transfer')
    const here = address(
      a.LocationStartNumber + ' ' + a.StreetNameAndWay,
      null,
      null,
      a.ApartmentUnitNumber,
    )
    if (
      site &&
      (account !== a.PropertyID ||
        JSON.stringify(site) !== JSON.stringify(here))
    )
      throw Error('Inconsistent street or unit')
    if (!site) {
      site = here
      account = a.PropertyID
      if (
        !Number.isInteger(a.LivingUnits) ||
        a.LivingUnits < 1 ||
        !/^(?:ONE|TWO|THREE|FOUR) FAMILY$|^CONDO/.test(clean(a.AssrLandUse)) ||
        (/CONDO/.test(clean(a.AssrLandUse)) && !site.unit_identifier)
      )
        throw Error('Unsupported residential classification')
      prop = {
        parcel_identifier: a.ParcelID,
        property_type: site.unit_identifier ? 'Unit' : 'Building',
        property_usage_type: 'Residential',
        number_of_units: a.LivingUnits,
        property_legal_description_text: null,
      }
    }
    const iso = new Date(a.SaleDate).toISOString().slice(0, 10),
      price = a.SalePrice
    if (sales.length && sales.at(-1).iso <= iso)
      throw Error('Duplicate or unordered sale date')
    if (price != null && (!Number.isFinite(price) || price < 0))
      throw Error('Invalid sale price')
    let filter
    if (price > 1) {
      const clauses = [
        "(SaleDate=DATE '" + iso + "' AND SalePrice=" + price + ')',
      ]
      const ref = clean(a.LegalReference).match(/^(\d+)[ \/-](\d+)$/)
      if (ref && +ref[1] && +ref[2])
        clauses.push(
          'LegalReference IN (' +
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
    sales.push({ iso, price, filter })
  }
  return { site, prop, sales }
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
