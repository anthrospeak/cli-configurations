export const config = { timeoutMs: 240000 }
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffix = {
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  CT: 'Ct',
  COURT: 'Ct',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  PL: 'Pl',
  PLACE: 'Pl',
  CV: 'Cv',
  COVE: 'Cv',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  PIKE: 'Pike',
  TER: 'Ter',
  TERRACE: 'Ter',
  TRL: 'Trl',
  TRAIL: 'Trl',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PT: 'Pt',
  POINT: 'Pt',
  SQ: 'Sq',
  SQUARE: 'Sq',
  XING: 'Xing',
  CROSSING: 'Xing',
  WALK: 'Walk',
  LOOP: 'Loop',
}
function address(street, city, state, zip, unit = null) {
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const type = suffix[parts.pop()]
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !type ||
    !parts.length ||
    !postal ||
    !/^[A-Z '-]+$/.test(clean(city)) ||
    !/^[A-Z]{2}$/.test(clean(state))
  )
    throw Error('Incomplete or ambiguous street address')
  return {
    country_code: 'US',
    state_code: clean(state),
    city_name: clean(city),
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: clean(unit) || null,
    route_number: null,
  }
}
function person(given, family) {
  const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (x) => x.toUpperCase())
  const names = clean(given).split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[names.at(-1).replace(/\.$/, '')] ?? null
  if (suffix) names.pop()
  const first = names.shift()?.replace(/\.$/, '')
  if (
    !first ||
    !/^[A-Z]+(?:[-'][A-Z]+)*$/.test(first) ||
    !/^[A-Z]+(?:[ '-][A-Z]+)*$/.test(clean(family)) ||
    names.some((n) => !/^[-A-Z'.]+$/.test(n))
  )
    return null
  return {
    first_name: title(first),
    middle_name: names.length ? title(names.join(' ')) : null,
    last_name: title(clean(family)),
    suffix_name: suffix,
    prefix_name: null,
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const parcel = captures.find((c) => c.name.startsWith('parcel-'))
  const id = parcel?.name.slice(7)
  const data = JSON.parse(await readCapture(parcel.name))
  const p = data.features?.[0]?.attributes
  if (
    parcel.request.url !== 'https://maps.nashville.gov/arcgis/rest/services/Cadastral/Parcels/MapServer/0/query' ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    p.APN !== id ||
    p.STANPAR !== id ||
    parcel.request.multiValueQueryString?.where?.[0] !== "STANPAR='" + id + "'" ||
    !Number.isInteger(p.ParID)
  )
    throw Error('Conflicting Davidson APN or PIN')
  if (
    clean(p.PropState) !== 'TN' ||
    p.PropFraction ||
    clean(p.PropAddr) !== clean(p.PropHouse + ' ' + p.PropStreet)
  )
    throw Error('Conflicting or unsupported situs')
  const situs = {
    ...address(p.PropAddr, p.PropCity, p.PropState, p.PropZip, p.PropSuite),
    county_name: 'Davidson',
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  const sources = {}
  for (const [i, c] of captures.entries()) {
    const name = 'source_http_request_' + i
    sources[c.name] = name
    await writeJson(name, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', name, doc)
  }
  async function entity(type, key, value, ...from) {
    await writeJson(key, value)
    for (const src of from) await link(type + '_has_source_http_request', key, sources[src])
  }
  await entity('normalized_address', 'normalized_address', situs, parcel.name)
  const pdf = captures.find((c) => c.name.startsWith('notice-'))
  if (
    captures.length !== 2 ||
    !pdf ||
    !/^https:\/\/capitalcitypostings\.com\/hubfs\/(?:Capital%20City%20Posting\/)?CCP%20TN\//.test(pdf.request.url)
  )
    throw Error('Expected one published Tennessee notice')
  const text = ocr(await readCaptureBytes(pdf.name))
    .join(' ')
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
  // Scope the recording to the security clause. Prior conveyances and the
  // courthouse sale venue are also printed in this notice format.
  const matches = (pattern) => [...text.matchAll(pattern)]
  const clauses = matches(
    /pursuant to the Deed of Trust executed by (.{1,210}?), to (.{1,130}?), as Trustee for (.{1,300}?) dated ([A-Za-z]+ \d{1,2}, \d{4}), and recorded on ([A-Za-z]+ \d{1,2}, \d{4}), as Instrument No\. (\d{8}-\d{7}), in the Register's Office for Davidson County, Tennessee/gi,
  )
  if (
    clauses.length !== 1 ||
    matches(/SUBSTITUTE TRUSTEE'S NOTICE OF SALE/gi).length !== 1 ||
    matches(/Deed of Trust executed by/gi).length !== 1
  )
    throw Error('Incomplete or ambiguous Davidson deed of trust')
  const [, trustors, trustee, beneficiary, signed, recorded, instrument] = clauses[0]
  function date(raw) {
    const [month, day, year] = raw.replace(',', '').split(' ')
    const m =
      'January February March April May June July August September October November December'
        .split(' ')
        .indexOf(month) + 1
    const iso = year + '-' + String(m).padStart(2, '0') + '-' + day.padStart(2, '0')
    if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid notice date')
    return iso
  }
  const recording = date(recorded)
  if (
    pdf.name !== 'notice-' + instrument ||
    recording.replace(/-/g, '') !== instrument.slice(0, 8) ||
    date(signed) > recording
  )
    throw Error('Conflicting deed recording')
  const parcels = matches(/Map\/Parcel(?: Number)?:\s*([\dA-Z .-]+?)(?= Current owner| Street Address)/gi)
  const apns = matches(/\bAPN:\s*([\dA-Z.-]+)/gi)
  if (
    parcels.length !== 1 ||
    matches(/Map\/Parcel(?: Number)?:/gi).length !== 1 ||
    [...parcels, ...apns].some((m) => clean(m[1]).replace(/[ .-]/g, '') !== id)
  )
    throw Error('Conflicting or missing notice parcel')
  const streets = matches(
    /Street Address: The street address of the property is believed to be ([^,]+), ([A-Z '-]+), TN (\d{5}(?:-\d{4})?), but/gi,
  )
  if (streets.length !== 1 || matches(/Street Address:/gi).length !== 1)
    throw Error('Missing or ambiguous collateral')
  const [, street, city, zip] = streets[0]
  const collateral = { ...address(street, city, 'TN', zip), county_name: 'Davidson' }
  if (JSON.stringify(collateral) !== JSON.stringify(situs)) throw Error('Collateral and Metro situs disagree')
  const lots = matches(/\bLot (?:No\. )?(\d+[A-Z]?)\b/gi)
  if (lots.length !== 1 || lots[0][1] !== /^LOT (\d+[A-Z]?)\b/.exec(clean(p.LegalDesc))?.[1])
    throw Error('Conflicting legal lot')
  // Cross-check the collateral subdivision, allowing differences in word
  // spacing and lot/section notation between the plat and Metro.
  const description = text.split(/Legal Description:/i)[1]?.split(/Being (?:all|the same)|Street Address:/i)[0]
  const subdivision = clean(p.LegalDesc)
    .replace(/^LOT \d+[A-Z]? (?:BLK \w+ )?(?:SEC\.? \d+ )?/, '')
    .split(/ SEC\.? | (?:CO )?\d+(?:ST|ND|RD|TH) ADDN/)[0]
  const compact = (s) => clean(s).replace(/[^A-Z0-9]/g, '')
  if (!subdivision || !compact(description).includes(compact(subdivision)))
    throw Error('Conflicting legal subdivision')
  // A nominee and a party entitled to enforce the debt need not be the lender.
  const lender = beneficiary
    .replace(
      /^Mortgage Electronic Registration Systems, Inc\., (?:as beneficiary, as|solely as) nominee for /i,
      '',
    )
    .replace(/, its successors and assigns,?$/i, '')
  if (/nominee|Mortgage Electronic Registration Systems/i.test(lender)) throw Error('Unresolved lender role')
  const loan = {
    loan_identifier: '47037:' + instrument,
    recording_date: recording,
    trustee_name: trustee,
    lender_name: lender,
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_amount: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    mortgage_type: null,
    note_amount: null,
    note_date: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  }
  await entity('loan', 'loan', loan, pdf.name)
  await entity('deed', 'deed', { deed_type: 'Deed of Trust', instrument_number: instrument }, pdf.name)
  await entity('parcel', 'parcel', { parcel_identifier: id }, parcel.name, pdf.name)
  await link('normalized_address_has_source_http_request', 'normalized_address', sources[pdf.name])
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  // Named deed signers are associated with the loan. This does not establish
  // the number of borrowers on the note or that the lien is still active.
  const parties = trustors.replace(
    /, (?:(?:an? )?(?:unmarried|single) (?:man|woman)|both unmarried|husband and wife)$/i,
    '',
  )
  for (const [i, value] of parties.split(/ and /i).entries()) {
    const name = 'person_' + i
    const parts = value.split(' ')
    const last = parts.pop()
    const who = person(parts.join(' '), last)
    if (!who || /\b(?:LLC|INC|TRUST|CORP)\b/i.test(value)) throw Error('Ambiguous deed signer')
    await entity('person', name, who, pdf.name)
    await link('person_has_loan', name, 'loan')
  }
}
