export const config = { timeoutMs: 300000 }

const api = 'https://prod-container.trueprodigyapi.com/public/property/'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const street = (value) =>
  clean(value).replace(
    /\b(DRIVE|LANE|STREET|ROAD|COURT|AVENUE|BOULEVARD|TRAIL)$/,
    (word) =>
      ({
        DRIVE: 'DR',
        LANE: 'LN',
        STREET: 'ST',
        ROAD: 'RD',
        COURT: 'CT',
        AVENUE: 'AVE',
        BOULEVARD: 'BLVD',
        TRAIL: 'TRL',
      })[word]
  )

function address(line, city, zip, county) {
  const words = street(line).split(' ')
  const number = words.shift()
  const suffix = 'Dr St Ln Blvd Pl Way Trl Ave Ct Ter Loop Cir Rd Pkwy Cv Path Hwy Pass Run Sq Bnd Xing'
    .split(' ')
    .find((x) => x.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !words.length ||
    !/^[A-Z '-]+$/.test(clean(city)) ||
    !/^\d{5}(-\d{4})?$/.test(zip) ||
    /#|\b(?:APT|UNIT|STE)\b/.test(line)
  )
    throw Error('Unresolved street or unit')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: null,
    city_name: clean(city),
    state_code: 'TX',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: county } : {}),
  }
}

function person(raw, surnameFirst) {
  const parts = clean(raw).split(' ')
  if (
    parts.length < 2 ||
    parts.length > 4 ||
    parts.some((x) => !/^[A-Z]+$/.test(x)) ||
    /\b(?:INC|LLC|TRUST|BANK|LTD|COMPANY|MORTGAGE|CORP|UNKNOWN|CONFIDENTIAL|ET AL|JR|SR|III|II|LP|AND)\b/.test(
      clean(raw)
    )
  )
    return null
  const title = (x) => x[0] + x.slice(1).toLowerCase()
  const last = surnameFirst ? parts.shift() : parts.pop()
  return {
    first_name: title(parts.shift()),
    last_name: title(last),
    middle_name: parts.map(title).join(' ') || null,
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}

function iso(value) {
  const date = new Date(value + ' UTC')
  if (!Number.isFinite(date.getTime())) throw Error('Invalid trust deed date')
  return date.toISOString().slice(0, 10)
}

// Column-first OCR can separate an entire run of labels from their values.
// Realign only complete, ordered sections. Never repair numbers or names.
function noticeText(page) {
  let text = clean(page.vision || page.tesseract || page.livetext)
    .replace(/[’‘]/g, "'")
    .replace(/(PROPERTY COUNTY|ORIGINAL MORTGAGOR\/GRANTOR); /g, '$1: ')
    .replace('LEGA! DESCRIPTION OF PROPERTY', 'LEGAL DESCRIPTION OF PROPERTY')
  const columns =
    /DEED OF TRUST INFORMATION: DATE: GRANTOR\(S\): ORIGINAL MORTGAGEE: ORIGINAL PRINCIPAL: RECORDING INFORMATION: PROPERTY COUNTY: PROPERTY: PROPERTY ADDRESS: ([A-Z]+ \d+, \d{4}) (.{2,140}?) (MORTGAGE ELECTRONIC REGISTRATION SYSTEMS.{1,200}?) (\$[\d,]+\.\d{2}) (\d{10}) (TRAVIS) (LOT .{1,540}? TEXAS\.) (\d+ .{1,90}? TX \d{5}) MORTGAGE SERVICING INFORMATION:/
  text = text.replace(
    columns,
    'DEED OF TRUST INFORMATION: DATE: $1 GRANTOR(S): $2 ORIGINAL $3 ORIGINAL PRINCIPAL: $4 RECORDING INFORMATION: $5 PROPERTY COUNTY: $6 PROPERTY: $7 PROPERTY ADDRESS: $8 MORTGAGE SERVICING INFORMATION:'
  )
  return text
}

// TCAD's older references may omit leading zeros in the sequence or end
// in TR. This comparison never changes the recorded reference we emit.
function sequence(value) {
  const parts = /^(\d{4})(\d{1,6})(?:TR)?$/.exec(value)
  return parts && Number(parts[1] + parts[2].padStart(6, '0'))
}

function parseNotice(pages, instrument, site, city, deeds) {
  const text = pages.map(noticeText)
  const first = text[0]
  const lines = String(pages[0].vision || pages[0].tesseract || pages[0].livetext)
    .split(/\r?\n/)
    .map(clean)
  const heading =
    /NOTICE OF (?:SUBSTITUTE TRUSTEE'S SALE|ACCELERATION AND NOTICE OF TRUSTEE'S SALE|FORECLOSURE SALE)/g
  const marker = /\b(?:DEED OF TRUST (?:DATE|INFORMATION)|DEED OF TRUST DATED)\b/g
  if (
    text.some((s) => !s) ||
    first.match(heading)?.length !== 1 ||
    text.join(' ').match(marker)?.length !== 1 ||
    text
      .slice(1)
      .some(
        (s) =>
          s.slice(0, 140).match(heading) ||
          /PROPERTY ADDRESS(?:\/MAILING ADDRESS)?:|INSTRUMENT NO\.?: \d{10}/.test(s)
      )
  )
    throw Error('Unrecognized or multiple notices')

  // Match the labeled security instrument, not a subdivision plat, filing
  // stamp, modification, assignment or the separate conveyance deed.
  const filed =
    first.includes('SECURITY INSTRUMENT:') &&
    first.match(
      /DEED OF TRUST DATED ([A-Z]+ \d+, \d{4}) AND RECORDED ON ([A-Z]+ \d+, \d{4}) (?:AT|AS) INSTRUMENT NUMBER (\d+) IN THE REAL PROPERTY RECORDS OF TRAVIS COUNTY, TEXAS/
    )
  const date = first.match(/DEED OF TRUST (?:DATE:|INFORMATION: DATE:) ([A-Z]+ \d+, \d{4})/)
  if (
    (first.match(/\bINSTRUMENT (?:NO\.?|NUMBER):? \d{10}\b/g) || []).length > 1 ||
    (first.match(/PROPERTY ADDRESS(?:\/MAILING ADDRESS)?:/g) || []).length > 1
  )
    throw Error('Multiple instruments or addresses')
  const recorded = first.match(/\b(?:INSTRUMENT NO\.?|RECORDING(?: INFORMATION)?):? (\d{10})\b/)
  if (
    filed
      ? filed[3] !== instrument
      : !date || recorded?.[1] !== instrument || !first.includes('PROPERTY COUNTY: TRAVIS')
  )
    throw Error('Missing or inconsistent original Travis deed of trust')
  const signed = iso(filed ? filed[1] : date[1])
  const warranty = deeds.filter(
    (d) =>
      ['WD', 'SW'].includes(d.deedType) &&
      d.deedDt?.slice(0, 10) === signed &&
      sequence(d.instrumentNum) === Number(instrument) - 1
  )
  if (warranty.length !== 1) throw Error('Missing same-day companion warranty deed')

  // The case number sits immediately above the street. Preserve the
  // printed line boundary when the address precedes the title.
  const header = lines.findIndex((line) => line.startsWith('NOTICE OF FORECLOSURE SALE'))
  const headerLines = lines.slice(0, header).filter((line) => line && !line.endsWith(':'))
  const address = filed
    ? headerLines.at(-1)?.match(/^(\d+ [A-Z0-9 .'-]+), ([A-Z ]+), TX (\d{5})$/)
    : first.match(/PROPERTY ADDRESS(?:\/MAILING ADDRESS)?: (.+?) (?:TX|TEXAS) (\d{5})\b/)
  const expected = street(site.streetPrimary)
  const line = filed ? address?.[1] : address?.[1]?.replace(/,/g, '')
  const town = clean(city)
  if (
    !address ||
    (filed
      ? address[2] !== town || street(line) !== expected
      : !line.endsWith(' ' + town) || street(line.slice(0, -town.length - 1)) !== expected) ||
    address.at(-1) !== site.zip
  )
    throw Error('Collateral street, unit, city or ZIP mismatch')
  const descriptions = first.match(
    /(?:LEGAL DESCRIPTION OF PROPERTY TO BE SOLD|PROPERTY|DESCRIBED AS FOLLOWS): LOT [^:]{1,800}/g
  )
  if (descriptions?.length !== 1 || /\b(?:UNIT|SUITE|APT|CONDOMINIUMS?)\b/.test(descriptions[0]))
    throw Error('Ambiguous collateral or unmatched unit')
  const legal = first.match(
    /(?:LEGAL DESCRIPTION OF PROPERTY TO BE SOLD|PROPERTY|DESCRIBED AS FOLLOWS): LOT ([A-Z0-9-]+)[.,] (?:IN )?(?:BLOCK ([A-Z0-9-]+)[.,] )?/
  )
  if (!legal || legal[1] !== clean(site.lot) || (legal[2] || '') !== clean(site.block))
    throw Error('Collateral lot or block mismatch')

  const note = first.match(/NOTE DATED ([A-Z]+ \d+, \d{4}) IN THE AMOUNT OF \$([\d,]+\.\d{2})/)
  const principal = first.match(/\bORIGINAL PRINCIPAL(?: AMOUNT OF|:) \$([\d,]+\.\d{2})/)
  const amount = Number((note?.[2] || principal?.[1])?.replace(/,/g, ''))
  if (!(amount > 0)) throw Error('Unclear original principal')
  const lender =
    first.match(/AS BENEFICIARY,? (?:AS NOMINEE )?FOR (.{3,105}?)(?:,? ITS SUCCESSORS| RECORDED IN:)/)?.[1] ||
    first.match(/AS NOMINEE FOR (.{3,110}?) ORIGINAL PRINCIPAL:/)?.[1] ||
    first.match(/IN THE AMOUNT OF \$[\d,.]+ (.{3,95}?), WHOSE ADDRESS IS .{1,200}? IS THE CURRENT MORTGAGEE/)?.[1]
  const obligors = first.match(
    /NOTE IN THE ORIGINAL PRINCIPAL AMOUNT OF \$[\d,.]+ EXECUTED BY (.{3,130}?) AND PAYABLE TO/
  )?.[1]
  const grantors =
    first.match(/ORIGINAL MORTGAGOR\/GRANTOR: (.+?) (?:OR)?IGINAL BENEFICIARY/)?.[1] ||
    first.match(/GRANTOR\(S\): (.+?)(?:, HUSBAND AND WIFE)? ORIGINAL MORTGAGE/)?.[1] ||
    first.match(/DEED OF TRUST EXECUTED BY (.+?) SECURES THE REPAYMENT/)?.[1]
  return {
    amount,
    noteDate: note ? iso(note[1]) : null,
    recordingDate: filed ? iso(filed[2]) : null,
    lender: lender?.replace(/MORTGAGEE: /, '').replace(/[.,]+$/, '') || null,
    count: obligors ? obligors.split(' AND ').length : null,
    grantors:
      grantors
        ?.split(' AND ')
        .map((name) => person(name, false))
        .filter(Boolean) || [],
  }
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = (key) => captures.find((x) => x.name === key)?.request
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const sources = new Set()
  async function evidence(key, type, entity = type) {
    const ref = 'source_http_request_' + key.replace(/-/g, '_')
    if (!sources.has(key)) {
      await writeJson(ref, request(key))
      await link('source_http_request_has_source_document', ref, input.capture_documents[key])
      sources.add(key)
    }
    await link(type + '_has_source_http_request', entity, ref)
  }
  const query = request('roll')
  const id = query?.json?.pid?.value
  const roll = JSON.parse(await readCapture('roll'))
  if (
    query?.url !== api + 'search' ||
    query.json?.pid?.operator !== '=' ||
    typeof id !== 'string' ||
    !/^\d+$/.test(id) ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    roll.results.length !== Number(roll.totalProperty.propertyCount) ||
    roll.results.some((x) => String(x.pid) !== id || x.webSuppression || x.confidential)
  )
    throw Error('TCAD record does not match parcel')
  const years = roll.results
    .filter((x) => x.valueReady === 1 && x.active === 'Yes')
    .sort((a, b) => b.pYear - a.pYear)
  const site = years[0]
  if (
    !site ||
    !site.streetPrimary ||
    site.primarySitus !== 1 ||
    site.state !== 'TX' ||
    !site.geoID ||
    new Set(years.map((x) => x.pYear)).size !== years.length ||
    years.some(
      (x) =>
        x.geoID !== site.geoID ||
        x.streetPrimary !== site.streetPrimary ||
        x.streetSecondary ||
        x.condoUnit ||
        x.zip !== site.zip ||
        (x.city && site.city && x.city !== site.city)
    )
  )
    throw Error('Conflicting TCAD history or unsupported unit')
  const permitRows = request('permits') ? JSON.parse(await readCapture('permits')) : []
  if (
    request('permits') &&
    (request('permits').url !== 'https://data.austintexas.gov/resource/3syk-w9eu.json' ||
      request('permits').multiValueQueryString.tcad_id[0] !== site.geoID)
  )
    throw Error('Wrong permit query')
  // Multiple storefronts may share a geographic ID. Both the modern
  // address and the permit location must identify the same street. Older
  // Austin exports right-pad the street before a letter and 00000.
  if (permitRows.some((p) => p.tcad_id !== site.geoID)) throw Error('Austin permit geographic ID mismatch')
  const permits = permitRows.filter((p) => street(p.original_address1) === street(site.streetPrimary))
  const city = site.city || permits[0]?.original_city
  if (
    (permitRows.length && !permits.length) ||
    permits.some(
      (p) =>
        street(p.permit_location?.replace(/\s{5,}[A-Z]\s+00000$/, '')) !== street(site.streetPrimary) ||
        clean(p.original_city) !== clean(city) ||
        p.original_state !== 'TX' ||
        p.original_zip !== site.zip
    )
  )
    throw Error('Austin permit situs conflict')
  const situs = address(site.streetPrimary, city, site.zip, 'Travis')
  await writeJson('normalized_address', situs)
  await evidence('roll', 'normalized_address')
  if (permits.length) await evidence('permits', 'normalized_address')
  if (!input.parcel) await writeJson('parcel', { parcel_identifier: id })
  await evidence('roll', 'parcel')

  if (request('deeds')?.url !== api + id + '/deeds') throw Error('TCAD deed parcel mismatch')
  const deeds = JSON.parse(await readCapture('deeds')).results
  const notices = captures.filter((c) => c.name.startsWith('notice-'))
  const notice = notices[0]
  const instrument = notice?.name.slice(7)
  if (
    notices.length !== 1 ||
    !/^\d{10}$/.test(instrument) ||
    !/^https:\/\/adc-tenbox-prod\.imgix\.net\/resi\/propertyDocuments\/\d+\/NOTICE_OF_SALE\/[A-F0-9]{32}\.v\d+\.pdf$/.test(
      notice.request.url
    )
  )
    throw Error('Expected exactly one posted sale notice')
  const pages = ocr(readCaptureBytes(notice.name), { engines: true })
  const fact = parseNotice(pages, instrument, site, city, deeds)
  // Grantors may differ from note signers. The foreclosure filing date
  // and trustee appointment are not the original recording and trustee.
  await writeJson('loan', {
    loan_identifier: '48453:' + instrument,
    recording_date: fact.recordingDate,
    loan_amount: fact.amount,
    note_amount: fact.amount,
    note_date: fact.noteDate,
    borrower_count: fact.count,
    lender_name: fact.lender,
    loan_closing_date: null,
    loan_purpose_type: null,
    lien_priority_type: null,
    mortgage_type: null,
    loan_term_months: null,
    note_rate_percent: null,
    end_date: null,
    interest_rate_type: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    trustee_name: null,
    mers_mortgage_identification_number: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: instrument })
  await link('loan_has_deed', 'loan', 'deed')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_address', 'loan', 'normalized_address')
  await evidence(notice.name, 'loan')
  await evidence(notice.name, 'deed')
  await evidence(notice.name, 'normalized_address')
  await evidence('deeds', 'parcel')
  await evidence('deeds', 'loan')
  if (fact.lender) {
    await writeJson('company', { name: fact.lender, sunbiz_document_number: null })
    await link('company_has_loan', 'company', 'loan')
    await evidence(notice.name, 'company')
  }
  for (const [i, grantor] of fact.grantors.entries()) {
    const key = 'person_' + i
    await writeJson(key, grantor)
    await link('person_has_loan', key, 'loan')
    await evidence(notice.name, 'person', key)
  }
}
