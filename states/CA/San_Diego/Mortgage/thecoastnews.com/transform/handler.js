// Only inspect the single notice that passed the instrument, APN and
// street checks. The trustee can be a successor to the original trustee.
function noticeTrustee(text) {
  const labelled =
    /Duly Appointed Trustee: ([A-Z][A-Z &.'-]{1,100}?,? (?:LLC|INC\.?|CORP\.?|CORPORATION)) (?=\d)/i.exec(
      text,
    )
  const appointed =
    /\b(?:AM|PM), ([A-Z][A-Z &.'-]{1,100}?,? (?:LLC|INC\.?|CORP\.?|CORPORATION)), as duly appointed trustee under and pursuant to Deed of Trust recorded/i.exec(
      text,
    )
  if (labelled || appointed) return (labelled || appointed)[1]
  // For the signature format, require the same corporation as the
  // recipient of trustee auction submissions.
  const signature = /\bDate: ([A-Z][A-Z &.'-]{1,100}? LOAN SERVICE CORPORATION) \d/i.exec(text)
  if (
    signature &&
    text.includes('to ' + signature[1] + ' by ') &&
    /held by duly appointed trustee\./i.test(text)
  )
    return signature[1]
  return null
}

// A named trustor is a party to the secured loan. This does not determine
// how many borrowers signed the note. Ignore ambiguous lists and titles.
function trustors(text) {
  const label = /\bTrustor(?:\(s\))?: (.{1,180}?) (?:Duly Appointed Trustee:|Recorded:)/i.exec(text)
  const execution =
    /\bState of California executed by: (.{1,180}?) WILL SELL AT PUBLIC AUCTION/i.exec(text)
  if (!label && !execution) return []
  const names = (label || execution)[1].replace(/&amp;|&#0*38;/gi, '&')
  const company = /^([A-Z0-9][A-Z0-9 .&'-]+ LLC), A CALIFORNIA LIMITED LIABILITY COMPANY$/i.exec(
    names,
  )
  if (company)
    return [{ kind: 'company', data: { name: company[1], sunbiz_document_number: null } }]
  const people = names
    .replace(/, (?:HUSBAND (?:AND|&) WIFE\b.*|AN UNMARRIED (?:MAN|WOMAN))$/i, '')
    .split(/ (?:AND|&) /i)
  const title = (value) => value[0].toUpperCase() + value.slice(1).toLowerCase()
  const results = []
  for (const person of people) {
    if (/\b(?:LLC|INC|TRUST|TRUSTEE|CORP|COMPANY|ET AL|AKA|DBA)\b/i.test(person)) return []
    const match = /^([A-Z]+) (?:([A-Z]+\.?) )?([A-Z]+)(?: (JR\.?|SR\.?|II|III|IV))?$/i.exec(person)
    if (!match) return []
    const suffix = match[4]?.replace('.', '').toUpperCase()
    results.push({
      kind: 'person',
      data: {
        first_name: title(match[1]),
        middle_name: match[2] ? title(match[2]) : null,
        last_name: title(match[3]),
        suffix_name: suffix === 'JR' ? 'Jr.' : suffix === 'SR' ? 'Sr.' : (suffix ?? null),
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    })
  }
  return results
}

// Match a single published notice, never an instrument or address elsewhere
// in the same issue. Reject assignments, loan modifications, multiple APNs
// and ambiguous recordings rather than choosing the closest number.
function recordedTrust(html, row, id) {
  const matches = []
  for (const section of html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = section[1]
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#8217;/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
    if (
      !text.includes(id) ||
      !/NOTICE OF TRUSTEE['’]S SALE/i.test(text) ||
      !/YOU ARE IN DEFAULT UNDER A DEED OF TRUST,? DATED \d{1,2}\/\d{1,2}\/\d{4}/i.test(text)
    )
      continue
    const parcels = new Set(
      (text.match(/\b\d{3}-\d{3}-\d{2}-\d{2}\b/g) || []).map((a) => a.replace(/-/g, '')),
    )
    if (
      parcels.size !== 1 ||
      !parcels.has(row.apn) ||
      !/(?:A\.?P\.?N\.?|Assessor['’]s Parcel No\.?)\s*:\s*\d{3}-\d{3}-\d{2}-\d{2}/i.test(text)
    )
      continue
    const ids = text.match(/\b\d{4}-\d{7}\b/g)
    if (ids?.length !== 1 || ids[0] !== id) continue
    const record =
      /\bRecorded:? (\d{1,2})\/(\d{1,2})\/(\d{4}),? as Instrument No\.? (\d{4}-\d{7})(?: in book , page)? of Official Records in the office of the (?:County )?Recorder of San Diego County\b/i.exec(
        text,
      )
    if (!record || record[4] !== id || record[3] !== id.slice(0, 4)) continue
    if (
      !/Deed of Trust $/i.test(text.slice(0, record.index)) &&
      !/Trustor(?:\(s\))?\s*:.{1,260} $/i.test(text.slice(0, record.index))
    )
      continue
    const date = [record[3], record[1].padStart(2, '0'), record[2].padStart(2, '0')].join('-')
    if (new Date(date).toISOString().slice(0, 10) !== date) throw Error('Invalid recording date')
    // Only unambiguous, single-site addresses with a city and ZIP are supported.
    const site =
      /(?:purported to be|purported property address is|other common designation of real property): (\d+ [A-Z0-9 .,'-]{3,110}?, (?:CA|CALIFORNIA) \d{5})\b/i.exec(
        text,
      )?.[1]
    if (
      !site ||
      !row.situs_address ||
      !row.situs_street ||
      !row.situs_suffix ||
      !row.situs_community ||
      row.situs_suite?.trim() ||
      row.situs_fraction?.trim()
    )
      continue
    const normalize = (s) =>
      s
        .toUpperCase()
        .replace(/[,\.]/g, '')
        .replace(/\bDRIVE\b/g, 'DR')
        .replace(/\bSTREET\b/g, 'ST')
        .replace(/\bCOURT\b/g, 'CT')
        .replace(/\bAREA (?=CA \d{5}$)/, '')
    const expected = [
      row.situs_address,
      row.situs_pre_dir,
      row.situs_street,
      row.situs_suffix,
      row.situs_post_dir,
      row.situs_community,
      'CA',
      row.situs_zip?.slice(0, 5),
    ]
      .filter(Boolean)
      .join(' ')
    if (normalize(site) === normalize(expected)) matches.push({ date, site, text })
  }
  if (matches.length !== 1)
    throw Error('Expected one recorded trust deed with matching APN and situs')
  return matches[0]
}

function address(row) {
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(row.situs_zip?.trim())
  const direction = (value) => (/^(N|NE|E|SE|S|SW|W|NW)$/.test(value) ? value : null)
  const street = row.situs_street?.trim()
  const city = row.situs_community?.trim() || ''
  const suffix = row.situs_suffix?.trim()
  const known =
    /^(AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PKWY|PL|RD|SQ|ST|TER|TRL|WAY|PLZ|PT|VW|WALK|PATH|ROW|CV|RUN|VIS|GLN)$/
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: /^[A-Z '\-]+$/.test(city) ? city : null,
    street_number: row.situs_address > 0 ? String(row.situs_address) : null,
    street_name: street && !/\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ? street : null,
    street_pre_directional_text: direction(row.situs_pre_dir),
    street_post_directional_text: direction(row.situs_post_dir),
    street_suffix_type: known.test(suffix) ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: row.situs_suite?.trim() || null,
    route_number: null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const row = data.features?.[0]?.attributes
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const where = request('parcel').multiValueQueryString.where[0]
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    data.exceededTransferLimit ||
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', address(row))
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)

  const notice = input.captures.captures.find((c) => /^notice-\d{4}-\d{7}$/.test(c.name))
  if (!notice) throw Error('Missing notice')
  const id = notice.name.slice('notice-'.length)
  const posts = JSON.parse(await readCapture(notice.name))
  const issue = request(notice.name).multiValueQueryString.slug[0]
  if (posts.length !== 1 || posts[0].link !== 'https://thecoastnews.com/' + issue + '/')
    throw Error('Publication mismatch')
  const { date, site, text } = recordedTrust(posts[0].content.rendered, row, id)
  // Unpaid debt in a public notice is not the original principal. The
  // trust deed date does not establish the promissory note date either.
  await writeJson('loan', {
    loan_identifier: '06073:' + id,
    recording_date: date,
    loan_amount: null,
    note_date: null,
    note_amount: null,
    lender_name: null,
    mortgage_type: null,
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: noticeTrustee(text),
    property_address_as_written: site,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('parcel', { parcel_identifier: row.apn })
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: id })
  const noticeSource = await source(notice.name)
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  await link('loan_has_source_http_request', 'loan', noticeSource)
  await link('deed_has_source_http_request', 'deed', noticeSource)

  for (const [i, party] of trustors(text).entries()) {
    const name = party.kind + '_' + (i + 1)
    await writeJson(name, party.data)
    await link(party.kind + '_has_loan', name, 'loan')
    await link(party.kind + '_has_source_http_request', name, noticeSource)
  }
}
