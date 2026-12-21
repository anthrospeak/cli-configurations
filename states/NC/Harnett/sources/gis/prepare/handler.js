const pinPattern = /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, message) {
  if (!ok) throw Error(message)
}
function valid(id) {
  return typeof id === 'string' && pinPattern.test(id)
}
function select(input, params) {
  check(
    !Object.keys(params || {}).length &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      valid(input.parcel_id),
    'Expected only Harnett parcel_id (map PIN)',
  )
  return input.parcel_id
}
const bad =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|UNDEFINED|TBD|N\/A|NA|VACANT|NO ADDRESS|NO NAME|NO SITUS|NOT AVAILABLE|PO BOX|P O BOX|MULTIPLE|AND|OR|UNDETERMINED|UNK)\b/
const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak Pnes Bch Ml Hls Fld Cmn Cor Crst Frd Holw'.split(
    ' ',
  )
function address(number, pre, name, type, post, unit, city, zip, full) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const road = [number, pre, name, type, post].filter(Boolean).join(' ')
  const line = clean(full).replace(/, /g, ' ')
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      (!pre || dir.test(pre)) &&
      (!post || dir.test(post)) &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      !bad.test(line) &&
      !bad.test(road) &&
      !bad.test(unit) &&
      !bad.test(city) &&
      !/\b(?:APT|STE|UNIT|LOT|BLDG|SUITE|BOX)\b/.test(name) &&
      ((suffix && !/\b\d+\b/.test(name)) || (!type && /^(US|NC) (?:HWY )?\d+[A-Z]?$/.test(name))) &&
      (!unit || /^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !dir.test(city) &&
      (!zip || /^(?!00000|99999)\d{5}$/.test(zip)),
    'Ambiguous situs',
  )
  const tail = [city, zip ? 'NC' : '', zip].filter(Boolean).join(' ')
  const units = unit
    ? [
        unit,
        '#' + unit,
        '# ' + unit,
        ...['APT', 'UNIT', 'STE', 'SUITE', 'LOT'].map((t) => t + ' ' + unit),
      ]
    : ['']
  check(
    units.some((u) => [road, u, tail].filter(Boolean).join(' ') === line),
    'Full situs conflicts with address components',
  )
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Harnett',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    postal_code: zip || null,
    plus_four_postal_code: null,
  }
}
const endpoint = 'https://gis.harnett.org/arcgis/rest/services/Tax/Parcels/MapServer/0/query'
function query(id) {
  return {
    where: ["PIN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  check(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one Harnett parcel',
  )
  const a = data.features[0].attributes
  check(
    valid(id) &&
      a.PIN === id &&
      /^\d[\d A-Z]+$/.test(a.PID) &&
      /\bHarnett - /.test(a.In_County) &&
      Number.isInteger(a.BuildingCount) &&
      a.BuildingCount >= 0,
    'Wrong PIN, jurisdiction or building count',
  )
  const addr = address(
    ...[
      a.HouseNumber,
      a.StreetDirection,
      a.StreetName,
      a.StreetType,
      a.StreetSuffix,
      a.UnitNumber,
      a.ParCity,
      a.ParZipCode,
      a.PhysicalAddress,
    ].map(clean),
  )
  check(
    clean(a.ParAddress) === clean(a.PhysicalAddress).replace(/, /g, ' '),
    'Inconsistent physical address',
  )
  check(
    Number.isFinite(a.Latitude) &&
      a.Latitude > 34 &&
      a.Latitude < 36 &&
      Number.isFinite(a.Longitude) &&
      a.Longitude > -80 &&
      a.Longitude < -78,
    'Invalid parcel location',
  )
  const property = {
    parcel_identifier: id,
    property_type: a.BuildingCount ? 'Building' : 'LandParcel',
    property_legal_description_text: clean(a.PropertyDescription) || null,
  }
  if (a.BuildingCount) property.build_status = 'Improved'
  if (a.ActualYearBuilt) {
    check(
      a.BuildingCount &&
        Number.isInteger(a.ActualYearBuilt) &&
        a.ActualYearBuilt >= 1600 &&
        a.ActualYearBuilt < 2100,
      'Invalid construction year',
    )
    property.property_structure_built_year = a.ActualYearBuilt
  }
  const use = {
    'Single Family': 'Residential',
    Commercial: 'Commercial',
    Industrial: 'Industrial',
    Agricultural: 'Agricultural',
  }[a.ParcelType]
  if (use) property.property_usage_type = use
  if (clean(a.Zoning) && !bad.test(clean(a.Zoning)))
    property.zoning = clean(a.Zoning).replace(/ - [\d.]+ ACRES \(100\.0%\)$/, '')
  if (
    clean(a.Development_Name) &&
    !bad.test(clean(a.Development_Name)) &&
    /^(MAJOR|MINOR|SUBDIVISION)$/i.test(a.Development_Type)
  )
    property.subdivision = clean(a.Development_Name)
  const location = {
    latitude: a.Latitude,
    longitude: a.Longitude,
    township: clean(a.Township) || null,
    lot: /^(?:L|LOT)#([A-Z0-9-]+)\b/.exec(property.property_legal_description_text)?.[1] || null,
    block: null,
    section: null,
    range: null,
  }
  return { a, addr, property, location }
}
function transfer(a) {
  if (
    !Number.isSafeInteger(a.DeedDate) ||
    a.DeedDate <= Date.UTC(1900, 0, 1) ||
    a.DeedDate === 0 ||
    a.DeedDate >= Date.UTC(2100, 0, 1) ||
    !a.SaleMonth ||
    !a.SaleYear
  )
    return
  const date = new Date(a.DeedDate)
  check(
    date.getUTCFullYear() === a.SaleYear && date.getUTCMonth() + 1 === a.SaleMonth,
    'Deed and sale dates conflict',
  )
  const sale = { ownership_transfer_date: date.toISOString().slice(0, 10) }
  return sale
}
async function acquireParcel({ input, params, tools }) {
  const pin = select(input, params)
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(pin),
  })
  check(response.status === 200, 'Parcel HTTP ' + response.status)
  const { a } = parcel(response.json(), pin)
  transfer(a)
  await tools.capture.save('parcel', response)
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
