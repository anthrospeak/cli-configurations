export const config = { timeoutMs: 500000 }

const text = (value) => String(value ?? '').trim() || null

function address(number, direction, name, suffix, city, zip) {
  const street = text(name)?.toUpperCase()
  const town = text(city)?.toUpperCase()
  const type = text(suffix)?.toUpperCase()
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(zip))
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    )
  const typeCode = suffixes.find((s) => s.toUpperCase() === type)
  const dir = text(direction)?.toUpperCase() ?? null
  const missing =
    /^(?:UNKNOWN|UNASSIGNED|NONE|NULL|N\/?A|NOT AVAILABLE|VACANT|NO ADDRESS|UNNAMED|TBD|PRIVATE|ADDRESS NOT ASSIGNED)$|PROTECTED|GOV\.? CODE/
  if (
    !/^[1-9]\d*[A-Z]?$/.test(text(number) ?? '') ||
    !street ||
    !/[A-Z0-9]/.test(street) ||
    missing.test(street) ||
    /#|\b(?:APT|UNIT|SUITE|STE|E|N|NE|NW|S|SE|SW|W)\b/.test(street) ||
    (dir && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) ||
    (type && !typeCode) ||
    !town ||
    !/^[A-Z][A-Z '-]*$/.test(town) ||
    missing.test(town) ||
    !postal ||
    !/^9[0-6]\d{3}$/.test(postal[1])
  )
    throw Error('Incomplete or unsupported property situs')
  return {
    street_number: text(number),
    street_pre_directional_text: dir,
    street_name: street,
    street_suffix_type: typeCode ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal[1],
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

// The group requires loan_has_address. Only use the property clause on
// the stamped page, never a return address or the trustee's mailing address.
function readDeed(text) {
  const stamp =
    /\bDoc\s*No\.?\s*((?:19|20)\d{9})\b.{0,65}?\d{1,2}:\d{2}\s*[ap]m\s*(\d\d)\/(\d\d)\/(\d\d)\b/i.exec(
      text,
    )
  if (
    !stamp ||
    stamp[1].slice(2, 4) !== stamp[4] ||
    !/\bDEED OF TRUST\b/i.test(text) ||
    !/County of San Bernardino\b/i.test(text) ||
    (text.match(/\bDoc\s*No\.?\s*\d{11}\b/gi) ?? []).length !== 1
  )
    throw Error('Missing or ambiguous San Bernardino deed stamp')
  const recordingDate = stamp[1].slice(0, 4) + '-' + stamp[2] + '-' + stamp[3]
  if (
    !Number.isFinite(Date.parse(recordingDate)) ||
    !new Date(recordingDate).toISOString().startsWith(recordingDate)
  )
    throw Error('Invalid recording date')
  const clause =
    /which has the address of (\d+) (?:(NE|NW|SE|SW|N|S|E|W) )?([A-Z0-9 '-]{1,70}?) ([A-Z]+)\.?, ([A-Z '-]+), CA (\d{5}(?:-\d{4})?)\b/i.exec(
      text,
    )
  if (!clause || (text.match(/which has the address of/gi) ?? []).length !== 1)
    throw Error('Missing unambiguous property street on deed')
  const suffix = clause[4].toUpperCase()
  const types = {
    STREET: 'ST',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    ROAD: 'RD',
    COURT: 'CT',
    LANE: 'LN',
    CIRCLE: 'CIR',
    PLACE: 'PL',
  }
  return {
    instrument: stamp[1],
    recordingDate,
    situs: address(clause[1], clause[2], clause[3], types[suffix] ?? suffix, clause[5], clause[6]),
  }
}

export async function handler({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const [capture] = input.captures.captures
  const match = /^exhibit-page-([1-9]\d{0,2}|1000)$/.exec(capture.name)
  const file = /^https:\/\/www\.fec\.gov\/files\/legal\/murs\/([1-9]\d{0,5})\.pdf$/.exec(
    capture.request.url,
  )
  if (
    input.captures.captures.length !== 1 ||
    capture.request.method !== 'GET' ||
    !match ||
    !file ||
    input.captures.request_identifier !== file[1] + ':' + match[1]
  )
    throw Error('Expected a public exhibit page')
  const page = Number(match[1])
  const pages = ocr(await readCaptureBytes(capture.name), { pages: page, engines: true })
  const scans = Object.values(pages[page - 1] ?? {}).map((t) => t.replace(/\s+/g, ' '))
  if (!scans.length) throw Error('Missing exhibit page')
  const parsed = scans.map(readDeed)
  // Single-engine runtimes can corroborate a second filed copy of this
  // instrument. Never use another page merely because it has an address.
  if (scans.length === 1) {
    for (const earlier of pages.slice(0, page - 1)) {
      for (const value of Object.values(earlier)) {
        const text = value.replace(/\s+/g, ' ')
        if (
          /\bDoc\s*No\.?\s*(\d{11})\b/i.exec(text)?.[1] !== parsed[0].instrument ||
          !/\bDEED OF TRUST\b/i.test(text)
        )
          continue
        parsed.push(readDeed(text))
      }
    }
    if (parsed.length < 2)
      throw Error('Cannot independently confirm property street with one OCR reading')
  }
  if (parsed.some((d) => JSON.stringify(d) !== JSON.stringify(parsed[0])))
    throw Error('Conflicting deed readings')
  const { instrument, recordingDate, situs } = parsed[0]
  const deed = scans[0]
  const trustee = /([A-Z][A-Z ]{2,69}), a California corporation, herein called Trustee/.exec(deed)
  const lender =
    /herein called Trustee and the Beneficiary, ([^,]{2,100}), a California Corporation, herein called Lender/i.exec(
      deed,
    )
  const principal = /principal sum of U\.S\.\s*\$[_ ]*((?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d)\b/i.exec(
    deed,
  )
  await writeJson('loan', {
    loan_identifier: '06071:' + instrument,
    recording_date: recordingDate,
    lender_name:
      lender && scans.every((scan) => scan.includes(lender[0])) ? lender[1].trim() : null,
    trustee_name:
      trustee && scans.every((scan) => scan.includes(trustee[0])) ? trustee[1].trim() : null,
    loan_amount:
      principal && scans.every((scan) => scan.includes(principal[0]))
        ? Number(principal[1].replace(/,/g, ''))
        : null,
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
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
  })
  await writeJson('normalized_address', situs)
  await writeJson('deed', { instrument_number: instrument, deed_type: 'Deed of Trust' })
  await writeJson('source_http_request', capture.request)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request',
  )
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_source_http_request', 'loan', 'source_http_request')
  await link('deed_has_source_http_request', 'deed', 'source_http_request')
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[capture.name],
  )
}
