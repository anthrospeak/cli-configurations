const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const directions = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes = {
  ST: 'St',
  STREET: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  RD: 'Rd',
  ROAD: 'Rd',
  BLVD: 'Blvd',
  DR: 'Dr',
  TER: 'Ter',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  WAY: 'Way',
  PL: 'Pl',
  TRL: 'Trl',
  PKWY: 'Pkwy',
  HWY: 'Hwy',
  SQ: 'Sq',
  CSWY: 'Cswy',
  PATH: 'Path',
  LOOP: 'Loop',
}
function address(number, pre, name, suffix, post, unit, city, zip) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !name ||
    !/[A-Z1-9]/.test(name) ||
    /\b(?:UNKNOWN|UNK|NO SITE|NO SITUS|NO STREET|TO BE ASSIGNED|VACANT|UNASSIGNED|UNAVAILABLE|UNDETERMINED|TBD|NONE|NULL|ADDRESS|UNNAMED|UNDESIGNATED|N\/A|WITHHELD|EXEMPT|REDACTED|NOT ASSIGNED)\b|^0+$|[#,]/.test(
      name,
    ) ||
    name.split(' ').some((w) => directions.test(w)) ||
    (pre && !directions.test(pre)) ||
    (post && !directions.test(post)) ||
    (suffix && !Object.hasOwn(suffixes, suffix)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9./-]*$/.test(unit) || /^(?:0+|UNKNOWN|NONE|N\/A|TBD|NULL)$/.test(unit)))
  )
    throw Error('Missing or ambiguous property street or unit')
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffixes[suffix] ?? null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city || null,
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Miami Dade',
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] && zip[2] !== '0000' ? zip[2] : null,
  }
}

const endpoint = 'https://apps.miamidadepa.gov/PApublicServiceProxy/PaServicesProxy.ashx'
function folio(value) {
  if (
    typeof value !== 'string' ||
    !/^(?:\d{13}|\d{2}-\d{4}-\d{3}-\d{4})$/.test(value) ||
    /^0+$/.test(value.replace(/-/g, ''))
  )
    throw Error('Expected a Miami-Dade folio string')
  return value.replace(/-/g, '')
}
function check(card, requested) {
  const p = card.PropertyInfo
  if (card.Completed !== true || p?.Status !== 'AC Active' || folio(p.FolioNumber) !== requested)
    throw Error('Missing, inactive or conflicting Miami-Dade folio')
  if (!Array.isArray(card.SiteAddress) || card.SiteAddress.length !== 1)
    throw Error('Expected one unambiguous property address')
  const a = card.SiteAddress[0]
  const [num, extra, pre, name, suffix, post, unit, city, postal] = [
    a.StreetNumber,
    a.HouseNumberSuffix,
    a.StreetPrefix,
    a.StreetName,
    a.StreetSuffix,
    a.StreetSuffixDirection,
    a.Unit,
    a.City,
    a.Zip,
  ].map(clean)
  const street = [num, extra, pre, name, suffix, post, unit].filter(Boolean).join(' ')
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(postal)
  if (
    !zip ||
    zip[1] === '00000' ||
    !city ||
    /^(?:N\/A|UNKNOWN|NONE|NULL|TBD|REDACTED)$/.test(city) ||
    clean(a.Address) !== street + ', ' + city + ', FL ' + postal
  )
    throw Error('Conflicting or incomplete property address components')
  if (
    clean(p.Subdivision) &&
    /^\d{9}$/.test(clean(p.Subdivision)) &&
    !requested.startsWith(clean(p.Subdivision))
  )
    throw Error('Conflicting folio and subdivision')
  const legalUnit = clean(card.LegalDescription?.Description).match(/(?:^|\|)UNIT ([\w.-]+)(?:\||$)/)
  if (legalUnit && legalUnit[1] !== unit) throw Error('Conflicting legal unit')
  return address(
    num + extra,
    pre,
    name,
    suffix,
    post,
    unit,
    city === 'UNINCORPORATED COUNTY' ? null : city,
    zip,
  )
}

async function acquireParcel({ input, params, tools }) {
  if (Object.keys(params ?? {}).length || Object.keys(input).join() !== 'parcel_id')
    throw Error('Expected parcel_id only')
  const id = folio(input.parcel_id)
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      Operation: ['GetPropertySearchByFolio'],
      clientAppName: ['PropertySearch'],
      folioNumber: [id],
    },
  })
  if (response.status !== 200) throw Error('Appraiser HTTP ' + response.status)
  check(response.json(), id)
  await tools.capture.save('card', response)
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
