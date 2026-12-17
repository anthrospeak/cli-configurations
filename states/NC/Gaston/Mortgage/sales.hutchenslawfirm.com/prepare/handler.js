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

const fields = 'PIN,AKPAR,PID,WHOLE_ADDRESS,PHYSSTRADD,POSTAL,STATE,ZIP'
async function parcel(input, tools) {
  const ids = [
    input.parcel_id,
    input.source_identifier,
    input.parcel?.parcel_identifier,
    input.request_identifier,
  ].filter((x) => x != null)
  // The NC OneMap CSV also encodes the PIN in its serialized where clause.
  let query = input.multiValueQueryString
  if (typeof query === 'string' && query.trim()) query = JSON.parse(query)
  if (query?.where) {
    const rows = query.where
    const m =
      Array.isArray(rows) &&
      rows.length === 1 &&
      /^cntyname='Gaston' AND parno='(\d{4}-\d{2}-\d{4})'$/i.exec(rows[0])
    if (!m) throw Error('Unexpected parcel seed filter')
    ids.push(m[1])
  }
  const id = ids[0]
  if (
    typeof id !== 'string' ||
    !/^\d{4}-\d{2}-\d{4}$/.test(id) ||
    ids.some((x) => x !== id) ||
    (input.county && clean(input.county) !== 'GASTON')
  )
    throw Error('Expected consistent Gaston PIN strings')
  const response = await tools.http.get(
    endpoint +
      '?where=' +
      encodeURIComponent("PIN='" + id + "'") +
      '&outFields=' +
      fields +
      '&returnGeometry=false&f=json',
  )
  if (response.status !== 200) throw Error('Parcel query HTTP ' + response.status)
  const { p, situs } = readParcel(response.json(), id)
  if (input.parcel_number != null && input.parcel_number !== p.AKPAR)
    throw Error('County parcel number mismatch')
  if (input.situs != null && clean(input.situs) !== clean(p.PHYSSTRADD))
    throw Error('Situs mismatch')
  if (
    input.normalized_address &&
    Object.entries(input.normalized_address).some(
      ([key, value]) => value != null && clean(value) !== clean(situs[key]),
    )
  )
    throw Error('Seed address conflict')
  await tools.capture.save('parcel', response)
  return { p, situs }
}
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
export async function fetch({ input, tools }) {
  const { p, situs } = await parcel(input, tools)
  let ids = input.case_ids ?? (input.case_id == null ? null : [input.case_id])
  if (!ids) {
    const index = await tools.http.get('https://sales.hutchenslawfirm.com/NCfcSalesList.aspx')
    if (index.status !== 200) throw Error('Trustee index unavailable')
    const $ = tools.cheerio.load(index.text())
    ids = []
    $('tr').each((_, tr) => {
      const row = $(tr)
        .children('td')
        .toArray()
        .map((td) => $(td).text().trim())
      if (row.length !== 8 || row[2] !== 'Gaston, NC') return
      const c = /^(.+), NC (\d{5}(?:-\d{4})?)$/.exec(row[5])
      if (!c) return
      try {
        collateral(row[4], c[1], 'NC', c[2], situs)
      } catch {
        return
      }
      ids.push(row[0])
    })
  }
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 20 ||
    ids.some((x) => typeof x !== 'string' || !/^\d+-\d+$/.test(x))
  )
    throw Error('Expected one or more matching trustee cases')
  let n = 0,
    checked = false
  for (const caseId of new Set(ids)) {
    const result = await tools.http.get(detailURL + '?ID=' + caseId + '&bidsID=')
    if (result.status !== 200) throw Error('Trustee detail HTTP ' + result.status)
    const row = notice(tools.cheerio.load(result.text()), caseId, situs)
    if (row.addresses.length > 1 && !checked) {
      if (!/^\d+$/.test(p.PID)) throw Error('Invalid PID')
      const points = await tools.http.get(
        addressURL +
          '?where=' +
          encodeURIComponent("PID='" + p.PID + "'") +
          '&outFields=PID,WHOLE_ADDRESS,UNIT,POSTAL,STATE,ZIP,STATUS,MASTER&returnGeometry=false&f=json',
      )
      if (points.status !== 200) throw Error('Missing address points')
      checkRange(points.json(), p, row.addresses)
      await tools.capture.save('points', points)
      checked = true
    }
    await tools.capture.save('case-' + ++n, result)
  }
}
