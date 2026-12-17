import { load } from 'cheerio'
const detailURL = 'https://sales.hutchenslawfirm.com/fcSaleDetail.aspx'
const addressURL =
  'https://gis.gastoncountync.gov/publicgis/rest/services/PublicGIS/Address/MapServer/0/query'

// A range is accepted only when the address-point layer independently
// lists both endpoints on the same PIN's PID, with one CAMA master situs.
function collateral(street, city, state, zip, situs) {
  const range = /^(\d+)-(\d+) (.+)$/.exec(street)
  const lines = range ? [range[1] + ' ' + range[3], range[2] + ' ' + range[3]] : [street]
  const addresses = lines.map((line) => ({
    ...address(line, city, state, zip),
    county_name: 'Gaston',
  }))
  if (range && Number(range[1]) >= Number(range[2])) throw Error('Invalid street range')
  if (!addresses.some((a) => JSON.stringify(a) === JSON.stringify(situs)))
    throw Error('Deed of trust address conflict')
  return addresses
}
function notice($, caseId, situs) {
  const get = (k) =>
    $('#' + k + 'Label')
      .text()
      .trim()
  const bookPage = /^(\d+)\s*\/\s*(\d+)$/.exec(get('BookPage'))
  if (
    $('#BookPageLabel').length !== 1 ||
    $('#AddressLabel').length !== 1 ||
    get('County') !== 'Gaston, NC' ||
    get('HSBCaseNo') !== caseId ||
    !get('SaleDate') ||
    !get('SPNo') ||
    !bookPage
  )
    throw Error('Missing or mismatched Gaston trustee record')
  const street = get('Address'),
    city = get('City'),
    state = get('State'),
    zip = get('Zip')
  return {
    book: bookPage[1],
    page: bookPage[2],
    written: street + ', ' + city + ', ' + state + ' ' + zip,
    addresses: collateral(street, city, state, zip, situs),
  }
}
function checkRange(data, p, addresses) {
  const points = data.features?.map((f) => f.attributes)
  if (
    data.exceededTransferLimit ||
    points?.length !== addresses.length ||
    points.filter((v) => v.MASTER === 'Yes').length !== 1
  )
    throw Error('Ambiguous collateral range')
  for (const a of addresses) {
    if (
      !points.some(
        (v) =>
          v.PID === p.PID &&
          v.STATUS === 'EXISTING' &&
          !clean(v.UNIT) &&
          (v.MASTER === 'Yes') === (clean(v.WHOLE_ADDRESS) === clean(p.PHYSSTRADD)) &&
          JSON.stringify({
            ...address(v.WHOLE_ADDRESS, v.POSTAL, v.STATE, v.ZIP),
            county_name: 'Gaston',
          }) === JSON.stringify(a),
      )
    )
      throw Error('Range endpoint does not match parcel')
  }
}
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
}
function address(street, city, state, zip, unit = '') {
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    !city ||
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
    unit_identifier: clean(unit).replace(/^#/, '') || null,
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
    p.PIN !== id ||
    !/^\d{4}-\d{2}-\d{4}$/.test(id) ||
    p.AKPAR !== p.PID ||
    !p.AKPAR ||
    p.STATE !== 'NC' ||
    clean(p.WHOLE_ADDRESS) !== clean(p.PHYSSTRADD)
  )
    throw Error('Parcel or situs conflict')
  const situs = { ...address(p.PHYSSTRADD, p.POSTAL, p.STATE, p.ZIP), county_name: 'Gaston' }
  return { p, situs }
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = input.captures.captures.find((c) => c.name === 'parcel').request
  const id = /^PIN='([0-9-]+)'$/.exec(request.multiValueQueryString?.where?.[0])?.[1]
  if (
    request.url !== endpoint ||
    !id ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw Error('Unexpected Gaston parcel request')
  const { p, situs } = readParcel(JSON.parse(await readCapture('parcel')), id)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, data, name = type, source = 'source_http_request') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, source)
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', situs)
  await put('parcel', { parcel_identifier: id })
  const captures = input.captures.captures
  const cases = captures.filter((c) => /^case-\d+$/.test(c.name))
  if (!cases.length) throw Error('Missing trustee evidence')
  const points = captures.find((c) => c.name === 'points')
  if (points) {
    if (
      points.request.url !== addressURL ||
      points.request.multiValueQueryString.where[0] !== "PID='" + p.PID + "'"
    )
      throw Error('Wrong collateral address request')
    await writeJson('source_http_request_points', points.request)
    await link('parcel_has_source_http_request', 'parcel', 'source_http_request_points')
  }
  const loans = new Map()
  for (const [i, c] of cases.entries()) {
    const caseId = c.request.multiValueQueryString?.ID?.[0]
    if (c.request.url !== detailURL || !/^\d+-\d+$/.test(caseId))
      throw Error('Wrong trustee request')
    const { book, page, written, addresses } = notice(
      load(await readCapture(c.name)),
      caseId,
      situs,
    )
    if (addresses.length > 1) {
      if (!points) throw Error('Missing address point proof')
      checkRange(JSON.parse(await readCapture('points')), p, addresses)
    }
    const key = book + '-' + page
    const identity = Number(book) + '-' + Number(page)
    const src = 'source_http_request_case_' + (i + 1)
    await writeJson(src, c.request)
    if (loans.has(identity)) {
      const previous = loans.get(identity)
      if (previous.written !== written) throw Error('Conflicting duplicate instruments')
      await link('loan_has_source_http_request', previous.loan, src)
      await link('deed_has_source_http_request', previous.deed, src)
      continue
    }
    // The trustee publishes book/page, not a separate recording number.
    // The sale date and opening bid are not loan dates or principal.
    const loan = await put(
      'loan',
      {
        borrower_count: null,
        end_date: null,
        lien_priority_type: null,
        loan_amount: null,
        loan_closing_date: null,
        loan_purpose_type: null,
        lender_name: null,
        mortgage_type: null,
        note_amount: null,
        note_date: null,
        note_rate_percent: null,
        occupancy: null,
        prepayment_penalty_indicator: null,
        recording_date: null,
        mers_mortgage_identification_number: null,
        loan_term_months: null,
        interest_rate_type: null,
        trustee_name: null,
        condominium_rider_indicator: null,
        planned_unit_development_rider_indicator: null,
        loan_identifier: '37071:' + key,
        property_address_as_written: null,
      },
      'loan_' + (i + 1),
      src,
    )
    const deed = await put(
      'deed',
      { book, page, deed_type: 'Deed of Trust' },
      'deed_' + (i + 1),
      src,
    )
    await link('parcel_has_loan', 'parcel', loan)
    await link('loan_has_address', loan, 'normalized_address')
    // Mortgage permits just one direct deed edge. Additional instruments
    // retain their own book/page, loan identifier and common source request.
    if (!loans.size) await link('loan_has_deed', loan, deed)
    loans.set(identity, { loan, deed, written })
  }
}
