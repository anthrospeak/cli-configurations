const tidy = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (value) => tidy(value).toUpperCase()
const parcelKey = (value) => tidy(value).replace(/[ .-]/g, '')
function street(value) {
  const tokens = upper(value).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  const direction = /^(N|S|E|W|NE|SE|NW|SW)$/
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const pre = direction.test(tokens[0]) && tokens.length > 2 ? tokens.shift() : null
  const names = {
    AVENUE: 'AVE',
    CIRCLE: 'CIR',
    COURT: 'CT',
    DRIVE: 'DR',
    STREET: 'ST',
    LANE: 'LN',
    ROAD: 'RD',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  let suffix = names[tokens.at(-1)] || tokens.at(-1)
  if (
    tokens.length > 1 &&
    /^(AVE|CIR|CT|DR|ST|LN|RD|BLVD|PL|PKWY|TRL|HWY|TER|WAY|TRCE|PT|CV|LOOP|PASS|PATH|RDG|RUN|GLN|SQ|BND|GRV|XING)$/.test(
      suffix,
    )
  )
    tokens.pop()
  else suffix = null
  if (
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    /#|\b(APT|STE|SUITE|UNIT|BLDG)\b/i.test(value)
  )
    throw Error('Missing street or ambiguous unit')
  return {
    street_number,
    street_name: tokens.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
  }
}
function sameStreet(value, address) {
  return Object.entries(street(value)).every(([k, v]) => address[k] === v)
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = (name) => captures.find((c) => c.name === name)?.request
  const read = async (name) => JSON.parse(await readCapture(name))
  const gis = await read('gis')
  const row = gis.features?.[0]?.attributes
  const id = row?.PARCELID
  if (
    typeof id !== 'string' ||
    !/^\d{16}$/.test(id) ||
    gis.features.length !== 1 ||
    gis.exceededTransferLimit ||
    parcelKey(row.ParcelNo) !== id ||
    req('gis')?.url !==
      'https://jccgis.jccal.org/server/rest/services/BOE/JCParcelsWMS/MapServer/0/query' ||
    req('gis').multiValueQueryString.where.join() !== "PARCELID='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('BOE parcel mismatch')
  const address = {
    ...street(row.ADDRAPT_PS),
    unit_identifier: null,
    city_name: upper(row.Property_City),
    state_code: 'AL',
    postal_code: tidy(row.ZIP),
    plus_four_postal_code: null,
    county_name: 'Jefferson',
    country_code: 'US',
    route_number: null,
  }
  if (
    tidy(row.APARTMENT) ||
    upper(row.Property_State) !== 'AL' ||
    !address.city_name ||
    !/^\d{5}$/.test(address.postal_code) ||
    (tidy(row.ADDR_APR) && !sameStreet(row.ADDR_APR, address))
  )
    throw Error('Conflicting Jefferson situs')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    if (input.capture_documents?.[name])
      await link(
        'source_http_request_has_source_document',
        source(name),
        input.capture_documents[name],
      )
  }
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  await emit('normalized_address', 'normalized_address', address, 'gis')
  return { read, req, emit, link, row, id, address, captures }
}

function party(value, lastFirst = false) {
  const name = tidy(value)
  if (/\b(LLC|INC|CORP|LTD|LP|COMPANY|BANK|CO LP|CORPORATION|PARTNERSHIP)\b/i.test(name))
    return ['company', { name, sunbiz_document_number: null }]
  const parts = upper(value).replace(/[.,]/g, '').split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
  if (suffix) parts.pop()
  if (
    parts.length < 2 ||
    parts.length > 4 ||
    parts.some((p) => !/^[A-Z]+(?:['-][A-Z]+)*$/.test(p) || /^(AND|ET|AL|TRUST|ESTATE)$/.test(p))
  )
    return null
  const title = (s) => s.toLowerCase().replace(/(^|['-])[a-z]/g, (c) => c.toUpperCase())
  const last = lastFirst ? parts.shift() : parts.pop()
  const person = {
    birth_date: null,
    first_name: null,
    last_name: null,
    middle_name: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
  person.first_name = title(parts.shift())
  person.middle_name = parts.map(title).join(' ') || null
  person.last_name = title(last)
  person.suffix_name = suffix || null
  return ['person', person]
}

export const config = { timeoutMs: 300000 }
function date(s) {
  const [, month, d, y] = /^([a-z]+) (\d\d?), (\d{4})$/i.exec(s) || []
  const m =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
      .split(' ')
      .indexOf(upper(month)) + 1
  const iso = y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0')
  if (!m || new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid notice date')
  return iso
}
// Parse the original security instrument only, before assignments and auction dates.
function terms(text) {
  const given =
    /mortgage given by (.{2,90}?), (?:A )?Single (?:Man|Woman) to Mortgage Electronic Registration Systems, Inc\., as mortgagee, as nominee for (.{2,115}?), dated ([a-z]+ \d{1,2}, \d{4}), and recorded at Instrument #\s*(\d{10}) on ([a-z]+ \d{1,2}, \d{4}), in the Office of the Judge of Probate of Jefferson County, Alabama/i.exec(
      text,
    )
  if (given) {
    const amount =
      /a Note in the original principal amount of [a-z -]+ \d+\/100 dollars \(\$([\d,]+\.\d{2})\), with interest/i.exec(
        text,
      )
    if (!amount || !(Number(amount[1].replace(/,/g, '')) > 0)) throw Error('Unconfirmed principal')
    return {
      grantor: given[1],
      lender: given[2],
      executed: date(given[3]),
      instrument: given[4],
      recorded: date(given[5]),
      principal: Number(amount[1].replace(/,/g, '')),
    }
  }
  const executed =
    /mortgage executed by (.{2,90}?), (?:unmarried|an unmarried (?:man|woman)|wife and husband), originally in favor of Mortgage Electronic Registration Systems, Inc\., as mortgagee, as nominee for (.{2,115}?), its successors and assigns, on ([a-z]+ \d{1,2}, \d{4}), said mortgage recorded in the Office of the Judge of Probate of Jefferson County, Alabama, Instrument Number (\d{10});/i.exec(
      text,
    )
  if (executed)
    return {
      grantor: executed[1],
      lender: executed[2],
      executed: date(executed[3]),
      instrument: executed[4],
    }
  const company =
    /a mortgage from ([\w .'-]+ LLC), AN ALABAMA LIMITED LIABILITY COMPANY to ([\w .'-]+ LLC), on the (\d{1,2})(?:st|nd|rd|th) day of ([a-z]+), (\d{4}), said mortgage recorded in the Office of the Judge of Probate of Jefferson County, Alabama, on ([a-z]+ \d{1,2}, \d{4}), at Instrument Number (\d{10})\b/i.exec(
      text,
    )
  if (!company) throw Error('Unrecognized Jefferson mortgage')
  return {
    grantor: company[1],
    lender: company[2],
    executed: date(company[4] + ' ' + company[3] + ', ' + company[5]),
    recorded: date(company[6]),
    instrument: company[7],
  }
}
function collateral(text, { id, address, row }) {
  const parcels = [...text.matchAll(/\bPARCEL (?:ID|NUMBER|NO\.?)\s*:?\s*([\d.-]+)/gi)]
  if (parcels.some((p) => parcelKey(p[1]) !== id)) throw Error('Notice parcel mismatch')
  const legal = upper(row.Legal_Desc)
  const lots = /\bLOTS? ([\dA-Z-]+(?: & [\dA-Z-]+)*)\b/.exec(legal)?.[1].split(' & ').sort()
  const printed = [
    ...new Set([...upper(text).matchAll(/\bLOT ([\dA-Z-]+)\b/g)].map((m) => m[1])),
  ].sort()
  if (!lots?.length || lots.join() !== printed.join()) throw Error('Collateral lots differ')
  const plat = /\b(?:PB )?(\d+)(?: PG |\/)(\d+)\b/.exec(legal)
  const maps = [...text.matchAll(/\bMAP BOOK (\d+), PAGES? (\d+)\b/gi)]
  const block = /\bBLK (\w+)\b/.exec(legal)?.[1]
  const strip = /\b([NSEW]) (\d+) FT OF LOT\b/.exec(legal)
  const printedStrip = /\b(NORTH|SOUTH|EAST|WEST) (\d+) FEET OF LOT\b/i.exec(text)
  if (
    !maps.length ||
    (plat && maps.some((m) => m[1] !== plat[1] || m[2] !== plat[2])) ||
    block !== /\bBLOCK (\w+)\b/i.exec(text)?.[1] ||
    (!parcels.length && !plat && !block) ||
    strip?.[1] !== printedStrip?.[1][0].toUpperCase() ||
    strip?.[2] !== printedStrip?.[2]
  )
    throw Error('Unverified plat or block')
  const labels = text.match(/commonly known as|property street address/gi) || []
  const lines = [
    ...text.matchAll(
      /(?:commonly known as:?|property street address for informational purposes:)\s*(\d+ [\w ., '-]{2,95}?,?\s+(?:AL|ALABAMA)\s+(\d{5}))\b/gi,
    ),
  ]
  if (
    !lines.length ||
    lines.length !== labels.length ||
    /\b(?:AL|ALABAMA)\s+\d{5}[ ,]+(?:APT|UNIT|SUITE|#)/i.test(text)
  )
    throw Error('Ambiguous notice address')
  for (const [, line, zip] of lines) {
    const local = upper(line).replace(/,?\s+(?:AL|ALABAMA)\s+\d{5}$/, '')
    const city = ' ' + address.city_name
    if (
      zip !== address.postal_code ||
      !local.endsWith(city) ||
      !sameStreet(local.slice(0, -city.length).trim().replace(/,$/, ''), address)
    )
      throw Error('Mortgage situs mismatch')
  }
  return lines[0][1]
}
export async function handler(ctx) {
  const c = await context(ctx)
  const docs = c.captures.filter((d) => /^notice-\d{10}$/.test(d.name))
  if (
    c.captures.length !== 2 ||
    docs.length !== 1 ||
    !/^https:\/\/adc-tenbox-prod\.imgix\.net\/resi\/propertyDocuments\/\d+\/NOTICE_OF_SALE\//.test(
      docs[0].request.url,
    )
  )
    throw Error('Expected one published notice')
  const name = docs[0].name
  const text = tidy(ctx.ocr(ctx.readCaptureBytes(name)).join(' '))
  if (
    (text.match(/NOTICE OF (?:FORECLOSURE SALE|SALE UNDER POWER)/gi) || []).length !== 1 ||
    (text.match(/mortgage (?:given by|executed by|from) /gi) || []).length !== 1
  )
    throw Error('Multiple or missing mortgages')
  const t = terms(text)
  if (name !== 'notice-' + t.instrument || (t.recorded && t.recorded < t.executed))
    throw Error('Original mortgage reference mismatch')
  const loan = {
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
    loan_identifier: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  }
  loan.loan_identifier = '01073:' + t.instrument
  loan.recording_date = t.recorded || null
  loan.lender_name = t.lender
  loan.note_amount = loan.loan_amount = t.principal ?? null
  // Execution of the mortgage alone does not establish a note or closing date.
  loan.property_address_as_written = collateral(text, c)
  await c.emit('loan', 'loan', loan, name)
  await c.emit('deed', 'deed', { deed_type: 'Mortgage', instrument_number: t.instrument }, name)
  await c.emit('parcel', 'parcel', { parcel_identifier: c.id }, 'gis')
  await c.link('parcel_has_loan', 'parcel', 'loan')
  await c.link('loan_has_address', 'loan', 'normalized_address')
  await c.link('loan_has_deed', 'loan', 'deed')
  await c.emit('company', 'company_lender', { name: t.lender, sunbiz_document_number: null }, name)
  await c.link('company_has_loan', 'company_lender', 'loan')
  for (const [i, person] of t.grantor.split(/ and /i).entries()) {
    const p = party(person)
    if (!p) throw Error('Unresolved mortgagor')
    const key = p[0] + '_mortgagor_' + i
    await c.emit(p[0], key, p[1], name)
    await c.link(p[0] + '_has_loan', key, 'loan')
  }
}
