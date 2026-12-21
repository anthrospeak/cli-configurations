const endpoint =
  'https://gis.gastoncountync.gov/publicgis/rest/services/PublicGIS/Parcels/MapServer/11/query'
const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(line)
  if (secondary && clean(unit)) throw Error('Ambiguous secondary address')
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    typeof city !== 'string' ||
    !/^[A-Z][A-Z '.-]*$/.test(clean(city)) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z0-9]/.test(parts.join(' ')) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||
    /^(?:00000|99999)/.test(zip) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(?:-?\d{4})?$/.test(zip) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw Error('Ambiguous or incomplete address')
  const plus = String(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city),
    state_code: state,
    postal_code: String(zip).slice(0, 5),
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function readParcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one unambiguous Gaston parcel')
  const p = data.features[0].attributes
  if (
    !p ||
    p.PIN !== id ||
    !/^\d{4}-\d{2}-\d{4}$/.test(id) ||
    p.AKPAR !== p.PID ||
    typeof p.AKPAR !== 'string' ||
    !/^[0-9]+$/.test(p.AKPAR) ||
    /^0+$/.test(p.AKPAR) ||
    p.STATE !== 'NC' ||
    clean(p.WHOLE_ADDRESS) !== clean(p.PHYSSTRADD)
  )
    throw Error('Parcel or situs conflict')
  const situs = { ...address(p.PHYSSTRADD, p.POSTAL, p.STATE, p.ZIP), county_name: 'Gaston' }
  return { p, situs }
}

const fields =
  'PIN,AKPAR,PID,WHOLE_ADDRESS,PHYSSTRADD,POSTAL,STATE,ZIP,YEARBLT,DESC1_DESC,property_use,LEGDESC_1,VacantImpro,Latitude,Longitude,XBEDRM,XBATHS,XHBATHS,SQFT,MULSTR,STRUCTTYPE,BASEMENT,parcel_year,FMV_IMPRV,FMV_LAND,FMV_TOTAL,TOTVAL,TAX_DISTRI,SALEDATE,SALE_YEAR,SALE_MTH,SALE_DAY,SALESAMT,DEED_BOOK,DEED_PAGE,DEEDTYPE,DEEDQUAL_CODEDESC,CURR_NAME1,CURR_NAME2,CURR_ADDR1,CURR_ADDR2,CURR_CITY,CURR_STATE,CURR_ZIPCODE,CALCAC,DEEDAC,PLAT_BOOK,PLAT_PAGE,Shape.STArea()'
async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).length !== 1 ||
    Object.keys(input)[0] !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{4}-\d{2}-\d{4}$/.test(input.parcel_id)
  )
    throw Error('Expected only parcel_id as a Gaston PIN string')
  const id = input.parcel_id
  const response = await tools.http.get(
    endpoint +
      '?where=' +
      encodeURIComponent("PIN='" + id + "'") +
      '&outFields=' +
      fields +
      '&returnGeometry=true&outSR=4326&f=json',
  )
  if (response.status !== 200) throw Error('Parcel query HTTP ' + response.status)
  readParcel(response.json(), id)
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
