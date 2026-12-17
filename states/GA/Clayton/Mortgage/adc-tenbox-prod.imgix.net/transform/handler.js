const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (s) => tidy(s).toUpperCase()
function street(line) {
  const tokens = upper(line).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  if (
    !/^\d+[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    /\b(APT|STE|UNIT|SUITE)\b|#/.test(upper(line))
  )
    throw Error('Expected an unambiguous street without a unit')
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffixes = {
    STREET: 'ST',
    ROAD: 'RD',
    PLACE: 'PL',
    DRIVE: 'DR',
    TRACE: 'TRCE',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    COURT: 'CT',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  const last = tokens[tokens.length - 1]
  const suffix = suffixes[last] || last
  const hasSuffix =
    tokens.length > 1 &&
    /^(ST|RD|PL|DR|TRCE|CIR|AVE|CT|LN|BLVD|TRL|PKWY|HWY|TER|WAY|PT|CV|XING|PASS|RDG|PLZ|WALK|PATH|RUN|SQ|BND|GLN|LOOP|VW|HL|CRK|GRV|MNR|MDW|VLY|PARK|HTS|LNDG|SPGS|LK)$/.test(
      suffix,
    )
  if (hasSuffix) tokens.pop()
  const pre = tokens.length > 1 && dir(tokens[0]) ? tokens.shift() : null
  if (!tokens.length || tokens.some(dir)) throw Error('Ambiguous street direction')
  return {
    street_number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: hasSuffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
  }
}

function date(s) {
  const v = tidy(s)
  if (!v) return null
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
  const raw = numeric
    ? numeric[3] + '-' + numeric[1].padStart(2, '0') + '-' + numeric[2].padStart(2, '0')
    : v
  if (!/^\d{4}-\d\d-\d\d$/.test(raw) || new Date(raw).toISOString().slice(0, 10) !== raw)
    throw Error('Invalid date')
  return raw
}

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = (n) => captures.find((c) => c.name === n).request
  const data = JSON.parse(await readCapture('gis'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.parcelid
  if (
    !id ||
    data.features.length !== 1 ||
    data.exceededTransferLimit ||
    req('gis').multiValueQueryString.where[0] !== "parcelid='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    upper(row.siteaddres) !== upper(row.streetno + ' ' + row.streetname) ||
    !row.sitecity ||
    !/^\d{5}$/.test(row.sitezip5)
  )
    throw Error('Conflicting or incomplete Clayton parcel')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc) await link('source_http_request_has_source_document', source(name), doc)
  }
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  const address = {
    ...street(row.siteaddres),
    city_name: upper(row.sitecity),
    postal_code: row.sitezip5,
    plus_four_postal_code: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Clayton',
    route_number: null,
    unit_identifier: null,
  }
  await emit('normalized_address', 'normalized_address', address, 'gis')
  return { emit, link, row, feature, id, req, address, captures }
}

function person(name) {
  const parts = upper(name).replace(/[.,]/g, '').split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts[parts.length - 1]]
  if (suffix) parts.pop()
  if (parts.length < 2 || parts.length > 4 || parts.some((p) => !/^[A-Z]+(?:['-][A-Z]+)*$/.test(p)))
    throw Error('Ambiguous name')
  const title = (s) => s.toLowerCase().replace(/(^|['-])[a-z]/g, (c) => c.toUpperCase())
  const last = title(parts.pop())
  return {
    first_name: title(parts.shift()),
    last_name: last,
    middle_name: parts.map(title).join(' ') || null,
    suffix_name: suffix || null,
    prefix_name: null,
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
export const config = { timeoutMs: 300000 }
function noticeDate(value) {
  if (/^\d/.test(value)) return date(value)
  const [, month, day, year] = /^([a-z]+) (\d{1,2}),\s*(\d{4})$/i.exec(value)
  const m =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
      .split(' ')
      .indexOf(upper(month)) + 1
  return date(m + '/' + day + '/' + year)
}
function collateral(text, row, address) {
  const legal =
    /LAND LOTS? (\d+)(?: AND (\d+))?,? OF THE (\d+)(?:ST|ND|RD|TH) DISTRICT.{0,135}?BEING (?:KNOWN AS )?LOT (\d+)\b/i.exec(
      text,
    )
  const ids = [
    ...text.matchAll(/(?:TMS|TAX ID|PARCEL ID)\s*#?\s*:?\s*(\d{5}[A-Z]?[ -][A-Z0-9]{4,7})\b/gi),
  ]
  if (
    !legal ||
    +legal[3] !== +row.parcelid.slice(0, 2) ||
    ![+legal[1], +legal[2]].includes(+row.parcelid.slice(2, 5)) ||
    'LOT ' + legal[4] !== upper(row.lot) ||
    ids.length !== (text.match(/\b(?:TMS|TAX ID|PARCEL ID)\b(?!-)/gi) || []).length ||
    ids.some((m) => upper(m[1]).replace('-', ' ') !== row.parcelid) ||
    /\b(?:APT|SUITE|UNIT)\s*#|\bAPT\.? \w+|\bUNIT (?:NO\.? )?\w+ (?:OF |AT )?\d+ /i.test(text) ||
    /\b(?:PARCEL|TRACT) (?:ONE|TWO|[12])\b|\b(?:CONDOMINIUM|APARTMENT)\b/i.test(text)
  )
    throw Error('Collateral lot or parcel mismatch')
  const addresses = [
    ...text.matchAll(/KNOWN AS (\d+ [^,]{1,65},\s*([A-Z '-]+),\s*(?:GA|GEORGIA)\s+(\d{5}))\b/gi),
  ]
  if (/\b(?:GA|GEORGIA)\s+\d{5}[ ,]+(?:APT|SUITE|UNIT|#)/i.test(text)) throw Error('Unmatched unit')
  if (!addresses.length) throw Error('No complete collateral address')
  for (const [, literal, city, zip] of addresses) {
    const printed = street(literal.split(',')[0])
    if (
      upper(city) !== address.city_name ||
      zip !== address.postal_code ||
      Object.keys(printed).some((k) =>
        k === 'street_name'
          ? printed[k].replace(/ /g, '') !== address[k].replace(/ /g, '')
          : printed[k] !== address[k],
      )
    )
      throw Error('Collateral address mismatch')
  }
  return addresses[0][1]
}
export async function handler(ctx) {
  const { emit, link, row, id, address, captures } = await context(ctx)
  const docs = captures.filter((c) => /^notice-\d+-\d+$/.test(c.name))
  if (
    captures.length !== 2 ||
    docs.length !== 1 ||
    !docs[0].request.url.startsWith('https://adc-tenbox-prod.imgix.net/resi/propertyDocuments/')
  )
    throw Error('Expected one published sale notice')
  const { name } = docs[0]
  const text = tidy(ctx.ocr(ctx.readCaptureBytes(name)).join(' '))
  if (
    (text.match(/NOTICE OF SALE UNDER POWER/gi) || []).length !== 1 ||
    (text.match(/original principal amount/gi) || []).length !== 1 ||
    (text.match(/(?:Security Deed from|Deed to Secure Debt given by) /gi) || []).length !== 1 ||
    !/CLAYTON COUNTY, GEORGIA/i.test(text)
  )
    throw Error('Ambiguous Clayton notice')
  // Restrict to the original deed clause. Assignments, derivation deeds and the sale date are separate events.
  const initial =
    /(?:Security Deed from|Deed to Secure Debt given by) (.{2,110}?) to (.{2,240}?), dated ([a-z]+ \d{1,2},\s*\d{4}|\d{2}\/\d{2}\/\d{4}),? (?:and )?recorded (?:on )?([a-z]+ \d{1,2},\s*\d{4}|\d{2}\/\d{2}\/\d{4}),? (?:in Deed Book |as Book No\. )(\d+)(?:, Page | and Page No\. )(\d+)\b/i.exec(
      text,
    )
  const note =
    /secure a Note of even date,? in the original principal amount of [A-Za-z0-9 /-]{0,150}\(?\$\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})\)?[,]? with interest/i.exec(
      text,
    )
  if (
    !initial ||
    !note ||
    note.index < initial.index ||
    name !== 'notice-' + initial[5] + '-' + initial[6]
  )
    throw Error('Original recorded instrument or principal not confirmed')
  const [, grantors, grantee, execution, recording, book, page] = initial
  const amount = Number(note[1].replace(/,/g, ''))
  const note_date = noticeDate(execution),
    recording_date = noticeDate(recording)
  if (!(amount > 0) || recording_date < note_date) throw Error('Invalid deed terms')
  const lender = tidy(grantee.split(/as nominee for /i).pop())
  if (/Mortgage Electronic Registration Systems/i.test(lender)) throw Error('Unresolved nominee')
  const parties = grantors.split(/ and /i)
  const literal = collateral(text, row, address)
  await emit(
    'loan',
    'loan',
    {
      loan_identifier: '13063:' + book + '/' + page,
      recording_date,
      note_date,
      loan_amount: amount,
      note_amount: amount,
      lender_name: lender,
      property_address_as_written: literal,
      borrower_count: null,
      end_date: null,
      interest_rate_type: null,
      lien_priority_type: null,
      loan_closing_date: null,
      loan_purpose_type: null,
      loan_term_months: null,
      mers_mortgage_identification_number: null,
      mortgage_type: null,
      note_rate_percent: null,
      occupancy: null,
      prepayment_penalty_indicator: null,
      trustee_name: null,
      condominium_rider_indicator: null,
      planned_unit_development_rider_indicator: null,
    },
    name,
  )
  await emit('deed', 'deed', { deed_type: 'Security Deed', book, page }, name)
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'gis')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  await link('parcel_has_loan', 'parcel', 'loan')
  await emit('company', 'company_lender', { name: lender, sunbiz_document_number: null }, name)
  await link('company_has_loan', 'company_lender', 'loan')
  // Grantors are parties to the security instrument. Their count does not prove the number obligated on the note.
  for (const [i, party] of parties.entries()) {
    if (/\b(LLC|INC|TRUST|CORP|LTD)\b/i.test(party)) throw Error('Expected personal grantors')
    await emit('person', 'person_' + i, person(party), name)
    await link('person_has_loan', 'person_' + i, 'loan')
  }
}
