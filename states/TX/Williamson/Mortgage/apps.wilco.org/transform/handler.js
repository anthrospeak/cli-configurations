export const config = { timeoutMs: 300000 }

function blankLoan() {
  return {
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
}

import * as cheerio from 'cheerio'

const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const cell = ($, key) => clean($('[id$="_View_' + key + '"]').text())

function street(line, city, zip, plus = null) {
  const tokens = upper(line).split(' ')
  const unit = /^(?:APT|UNIT|STE|#)$/.test(tokens[tokens.length - 2]) ? tokens.splice(-2)[1] : null
  const number = tokens.shift()
  const direction = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffix =
    'Dr Ln Ct St Ave Blvd Cv Cir Pl Pkwy Ter Way Rd Loop Path Trl Pass Bnd Pt Run Xing Hwy Sq Grv Park Rdg'
      .split(' ')
      .find((t) => t.toUpperCase() === tokens[tokens.length - 1])
  if (suffix && tokens.length > 1) tokens.pop()
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !tokens.length ||
    tokens.some((t) => direction.test(t) || /^(?:APT|UNIT|STE|#)/.test(t))
  )
    throw Error('Ambiguous street or unit')
  return {
    country_code: 'US',
    state_code: 'TX',
    county_name: 'Williamson',
    city_name: upper(city),
    postal_code: zip,
    plus_four_postal_code: plus,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
  }
}

export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: from + '_has_' + to })
  const requests = {}
  for (const { name, request } of input.captures.captures) {
    const source = 'source_http_request_' + name.replace(/-/g, '_')
    requests[name] = request
    await writeJson(source, request)
    if (input.capture_documents)
      await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
  async function emit(type, name, data, source = 'card') {
    await writeJson(name, data)
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_' + source.replace(/-/g, '_'),
    )
    return name
  }
  const gis = JSON.parse(await readCapture('gis'))
  const a = gis.features?.[0]?.attributes
  const id = a?.PropertyID
  const seed =
    input.parcel?.parcel_identifier ?? input.parcel?.parcel_id ?? input.captures.request_identifier
  if (seed && String(seed) !== id) throw Error('Seed parcel does not match WCAD PropertyID')
  const $ = cheerio.load(await readCapture('card'))
  const site = upper(a?.SITEADDRESS).match(/^(.+), ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/)
  if (
    gis.exceededTransferLimit ||
    gis.features?.length !== 1 ||
    !/^\d+$/.test(id) ||
    requests.gis.multiValueQueryString?.where?.join() !== "PropertyID='" + id + "'" ||
    !/^R\d+$/.test(a.PARCELID) ||
    !requests.card.url.endsWith('/' + a.PARCELID) ||
    cell($, 'tdPropertyID') !== a.PARCELID ||
    cell($, 'tdGIPropertyStatus') !== 'Active' ||
    !site ||
    a.UNIT ||
    upper(cell($, 'tdPropertyAddress')) !== site[0]
  )
    throw Error('WCAD ID or situs mismatch')
  const supplied = input.address?.full_address || input.address?.unnormalized_address
  if (supplied && upper(supplied) !== site[0] && upper(supplied) !== site[1])
    throw Error('Conflicting seed address')
  const address = street(site[1], site[2], site[3], site[4])
  if (address.unit_identifier) throw Error('Unit collateral needs independent identification')
  await emit('normalized_address', 'normalized_address', address, 'gis')
  const legal = cell($, 'tdGILegalDescription')
  const lot = upper(legal).match(/\bLOT\s+([\w-]+)/)?.[1] ?? null
  const block = upper(legal).match(/\bBLOCK\s+([\w-]+)/)?.[1] ?? null
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'gis')
  function person(first, middle, last) {
    const title = (s) => s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase())
    return {
      first_name: title(first),
      middle_name: middle ? title(middle) : null,
      last_name: title(last),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  }
  // Trustee sale notices are evidence of a recorded deed of trust. The
  // instrument date alone establishes neither note date nor recording date.
  const notices = Object.keys(requests).filter((n) => /^notice-\d{10}$/.test(n))
  if (!notices.length || !lot || !block || !/^S\d+ - /i.test(legal))
    throw Error('Need notices and platted collateral')
  function plat(s) {
    const tokens = {
      SECTION: 'SEC',
      PHASE: 'PH',
      ONE: '1',
      TWO: '2',
      THREE: '3',
      FOUR: '4',
      FIVE: '5',
      SIX: '6',
      SEVEN: '7',
      EIGHT: '8',
      NINE: '9',
      IV: '4',
      III: '3',
      II: '2',
    }
    return upper(s)
      .replace(/[^A-Z0-9 ]/g, '')
      .replace(/\b[A-Z]+\b/g, (word) => tokens[word] || word)
  }
  function collateral(raw) {
    const suffixes = {
      STREET: 'ST',
      DRIVE: 'DR',
      COURT: 'CT',
      TRAIL: 'TRL',
      LANE: 'LN',
      ROAD: 'RD',
      AVENUE: 'AVE',
      BOULEVARD: 'BLVD',
      COVE: 'CV',
      CIRCLE: 'CIR',
    }
    const directions = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' }
    const normalized = upper(raw)
      .replace(/[.,]/g, '')
      .split(' ')
      .map((t) => suffixes[t] || directions[t] || t)
      .join(' ')
    const expected = site[1] + ' ' + site[2] + ' TX ' + site[3]
    if (normalized === expected) return true
    // The district sometimes moves the cardinal direction behind the suffix.
    return (
      address.street_post_directional_text &&
      !address.street_pre_directional_text &&
      normalized ===
        [
          address.street_number,
          address.street_post_directional_text,
          address.street_name,
          upper(address.street_suffix_type),
          site[2],
          'TX',
          site[3],
        ].join(' ')
    )
  }
  for (const [i, source] of notices.entries()) {
    const pages = ocr(readCaptureBytes(source))
    const text = clean(pages.join(' '))
    const sections = text.split(/DEED OF TRUST INFORMATION\b/i)
    if (sections.length !== 2 || !/Property County:\s*Williamson\b/i.test(text))
      throw Error('Expected one Williamson notice')
    const section = sections[1]
    const instruments = [
      ...section.matchAll(/\bRecording\s+(?:Information:\s*)?(?:Deed Inst\.?\s*#\s*)?(\d{10})\b/gi),
    ]
    const instrument = instruments[0]?.[1]
    const dates = section.match(/\bDate:\s*([A-Z]+ \d{1,2}, (\d{4}))\s+Gr[a-z]+tor/i)
    const amounts = [...section.matchAll(/Original Principal:\s*\$([\d,]+\.\d{2})\b/gi)]
    if (
      instruments.length !== 1 ||
      source !== 'notice-' + instrument ||
      !dates ||
      Number(dates[2]) > Number(instrument.slice(0, 4)) ||
      amounts.length !== 1
    )
      throw Error('Ambiguous instrument, deed date or original principal')
    const principal = Number(amounts[0][1].replace(/,/g, ''))
    const addresses = [...section.matchAll(/Property Address:\s*(.{1,130}?\bTX\s+\d{5}(?:-\d{4})?)/gi)]
    const written = addresses[0]?.[1]
    const lots = [
      ...section.matchAll(
        /\bLOT\s+([\w-]+),?\s+BLOCK\s+([\w-]+),?\s+(?:OF\s+)?(.{1,130}?)(?=,?\s+(?:A SUBDIVISION|ACCORDING TO|AN ADDITION))/gi,
      ),
    ]
    if (
      addresses.length !== 1 ||
      !collateral(written) ||
      lots.length !== 1 ||
      upper(lots[0][1]) !== lot ||
      upper(lots[0][2]) !== block ||
      plat(lots[0][3]) !== plat(legal.split(',')[0].replace(/^S\d+ - /i, ''))
    )
      throw Error('Notice collateral does not uniquely match WCAD situs and plat')
    // In the two-column form OCR can place the Mortgagee label on either line.
    const parties = section.match(/Gr[a-z]+tor\(s\):\s*(.+?)\s+Original\s+(.+?)\s+Original Principal:/i)
    if (!parties) throw Error('Missing grantor and original mortgagee')
    const original = clean(parties[2].replace(/Mortgagee:/gi, ''))
    const lender = clean(
      original
        .split(/as nominee for\s+/i)
        .pop()
        .replace(/,?\s+its successors and assigns\.?$/i, ''),
    )
    if (!lender || /electronic registration systems/i.test(lender)) throw Error('Unresolved nominee')
    const loan = await emit(
      'loan',
      'loan_' + i,
      {
        ...blankLoan(),
        loan_identifier: '48491:' + instrument,
        loan_amount: principal,
        lender_name: lender,
        property_address_as_written: written,
        note_amount: /Promissory Note.{0,80}original principal amount of/i.test(section)
          ? principal
          : null,
      },
      source,
    )
    await link('loan_has_address', loan, 'normalized_address')
    await link('loan_has_source_http_request', loan, 'source_http_request_card')
    await link('parcel_has_loan', 'parcel', loan)
    const deed = await emit(
      'deed',
      'deed_' + i,
      { instrument_number: instrument, deed_type: 'Deed of Trust' },
      source,
    )
    // The group allows only one direct loan-to-deed relationship.
    if (i === 0) await link('loan_has_deed', loan, deed)
    const company = await emit(
      'company',
      'company_' + i,
      { name: lender, sunbiz_document_number: null },
      source,
    )
    await link('company_has_loan', company, loan)
    const grantors = parties[1]
      .replace(/,\s*(?:an? )?(?:unmarried|single) (?:wo)?man$/i, '')
      .split(/,?\s+and\s+(?:husband,\s*|wife,\s*)?/i)
    for (const [j, entry] of grantors.entries()) {
      const m = entry.match(/^([a-z'-]+) (?:([a-z]+)\.? )?([a-z'-]+)$/i)
      if (!m || /\b(?:LLC|INC|LP|TRUST)\b/i.test(entry)) continue
      const party = await emit('person', 'person_' + i + '_' + j, person(m[1], m[2], m[3]), source)
      await link('person_has_loan', party, loan)
    }
  }
}
