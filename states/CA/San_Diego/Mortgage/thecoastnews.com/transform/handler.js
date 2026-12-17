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

// One paragraph must identify one deed, one parcel and one collateral site.
// A repeated auction venue or an assignment elsewhere in the issue is insufficient.
function notices(html) {
  const rows = []
  for (const section of html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = section[1]
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#8217;/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
    if (
      text.match(/NOTICE OF TRUSTEE['’]S SALE/gi)?.length !== 1 ||
      /loan modification|assignment of deed of trust/i.test(text)
    )
      continue
    const trust =
      /YOU ARE IN DEFAULT UNDER A DEED OF TRUST,? DATED (\d{1,2}\/\d{1,2}\/\d{4})/i.exec(text)
    const parcels = new Set(text.match(/\b\d{3}-\d{3}-\d{2}-\d{2}\b/g) || [])
    const apn =
      /(?:A\.?P\.?N\.?|Assessor['’]s Parcel No\.?)\s*#?\s*:?\s*(\d{3}-\d{3}-\d{2}-\d{2})\b/i.exec(
        text,
      )?.[1]
    if (
      !trust ||
      parcels.size !== 1 ||
      !parcels.has(apn) ||
      text.match(/\b\d{4}-\d{7}\b/g)?.length !== 1
    )
      continue
    const record =
      /\bRecorded:?(?: on)? (\d{1,2}\/\d{1,2}\/\d{4}),? as Instrument No\.? (\d{4}-\d{7})(?: in book , page| \(or Book, Page\))? of (?:the )?Official Records (?:in the office of the (?:County )?Recorder )?of San Diego County\b/i.exec(
        text,
      )
    if (
      !record ||
      !/(?:Deed of Trust|Trustor(?:\(s\))?\s*:[^;]{1,260}) $/i.test(text.slice(0, record.index))
    )
      continue
    const sites = Array.from(
      text.matchAll(
        /(?:purported to be|purported property address is|other common designation of real property): (\d+ [A-Z0-9 #.,'-]{3,110}?, (?:CA|CALIFORNIA) \d{5}(?:-\d{4})?)\b/gi,
      ),
    )
    if (sites.length !== 1) continue
    const iso = (value) => {
      const [m, d, y] = value.split('/')
      const s = y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')
      return Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
        ? s
        : null
    }
    const date = iso(record[1]),
      signed = iso(trust[1]),
      id = record[2]
    if (
      !date ||
      !signed ||
      signed > date ||
      date.slice(0, 4) !== id.slice(0, 4) ||
      Date.parse(date) > Date.now()
    )
      continue
    rows.push({ id, apn: apn.replace(/-/g, ''), date, site: sites[0][1], text })
  }
  return rows
}

// Compare the complete site, retaining all directional and unit tokens.
function sameSite(site, row) {
  const normalize = (s) =>
    s
      .toUpperCase()
      .replace(/[,.]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\bCALIFORNIA (?=\d{5}(?:-\d{4})?$)/, 'CA ')
      .replace(/\bAREA (?=CA \d{5}(?:-\d{4})?$)/, '')
      .replace(/\b(?:UNIT|SUITE|APT)\b\s*|#\s*/g, '#')

      .replace(
        /\b(DRIVE|STREET|COURT|PLACE|AVENUE|ROAD|LANE|BOULEVARD|CIRCLE|PARKWAY|TERRACE|TRAIL|HIGHWAY)\b/g,
        (s) =>
          ({
            DRIVE: 'DR',
            STREET: 'ST',
            COURT: 'CT',
            PLACE: 'PL',
            AVENUE: 'AVE',
            ROAD: 'RD',
            LANE: 'LN',
            BOULEVARD: 'BLVD',
            CIRCLE: 'CIR',
            PARKWAY: 'PKWY',
            TERRACE: 'TER',
            TRAIL: 'TRL',
            HIGHWAY: 'HWY',
          })[s],
      )
  const expected = [
    row.situs_address,
    row.situs_pre_dir,
    row.situs_street,
    row.situs_suffix,
    row.situs_post_dir,
    row.situs_suite?.trim() ? '#' + row.situs_suite.trim() : null,
    row.situs_community,
    'CA',
    /\d{5}-\d{4}$/.test(site) ? row.situs_zip?.trim() : row.situs_zip?.slice(0, 5),
  ]
    .filter(Boolean)
    .join(' ')
  return normalize(site) === normalize(expected)
}

function address(row) {
  const clean = (v) => v?.trim() || ''
  const street = clean(row.situs_street),
    city = clean(row.situs_community),
    unit = clean(row.situs_suite)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(clean(row.situs_zip))
  const dir = (v) => {
    if (!clean(v)) return null
    if (!/^(N|NE|E|SE|S|SW|W|NW)$/.test(clean(v))) throw Error('Unsupported situs direction')
    return clean(v)
  }
  const suffix = clean(row.situs_suffix)
  const placeholder =
    /^(?:UNKNOWN|NONE|NULL|N\/?A|VACANT|NO (?:SITUS|ADDRESS)|UNASSIGNED|UNNAMED|TBD|0+)$/i
  if (
    !Number.isInteger(row.situs_address) ||
    row.situs_address <= 0 ||
    !street ||
    !/[A-Z]/i.test(street) ||
    placeholder.test(street) ||
    /\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    placeholder.test(city) ||
    !zip ||
    !/^9[12]/.test(zip[1]) ||
    clean(row.situs_fraction) ||
    clean(row.situs_building) ||
    clean(row.nucleus_situs_thru_fractn) ||
    (row.nucleus_situs_from_nbr && row.nucleus_situs_from_nbr !== row.situs_address) ||
    (row.nucleus_situs_thru_nbr && row.nucleus_situs_thru_nbr !== row.situs_address) ||
    (unit && placeholder.test(unit))
  )
    throw Error('Missing or ambiguous parcel situs')
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: city,
    street_number: String(row.situs_address),
    street_name: street,
    street_pre_directional_text: dir(row.situs_pre_dir),
    street_post_directional_text: dir(row.situs_post_dir),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: null,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}

function requestFor(input, name) {
  const hits = input.captures.captures.filter((c) => c.name === name)
  if (hits.length !== 1 || hits[0].request.method !== 'GET' || !input.capture_documents[name])
    throw Error('Missing or ambiguous source ' + name)
  return hits[0].request
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const row = data.features?.[0]?.attributes
  const request = (name) => requestFor(input, name)
  const query = request('parcel')
  if (
    query.url !==
      'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query' ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    typeof row?.apn !== 'string' ||
    row.apn_8 !== row.apn.slice(0, 8)
  )
    throw Error('Invalid parcel source')
  const where = query.multiValueQueryString.where.join()
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    where !== `apn='${row.apn}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const siteAddress = address(row)
  const notice = input.captures.captures.filter((c) => /^notice-\d{4}-\d{7}$/.test(c.name))
  if (notice.length !== 1) throw Error('Expected one notice issue')
  const name = notice[0].name
  const posts = JSON.parse(await readCapture(name))
  const publication = request(name)
  const issue = publication.multiValueQueryString.slug.join()
  if (
    publication.url !== 'https://thecoastnews.com/wp-json/wp/v2/posts' ||
    !/^legal-notices-[a-z]+-\d{1,2}-\d{4}$/.test(issue) ||
    posts.length !== 1 ||
    posts[0].link !== 'https://thecoastnews.com/' + issue + '/'
  )
    throw Error('Publication mismatch')
  const records = notices(posts[0].content.rendered).filter((r) => 'notice-' + r.id === name)
  if (
    records.length !== 1 ||
    records[0].apn !== row.apn ||
    !sameSite(records[0].site, row) ||
    !/^\d{4}-\d{2}-\d{2}T/.test(posts[0].date) ||
    !Number.isFinite(Date.parse(posts[0].date.slice(0, 10))) ||
    new Date(posts[0].date.slice(0, 10)).toISOString().slice(0, 10) !==
      posts[0].date.slice(0, 10) ||
    records[0].date > posts[0].date.slice(0, 10)
  )
    throw Error('Deed, recording date, APN or site mismatch')
  const { id, date, site, text } = records[0]
  if (/\b(?:assignment|modification)\b.{0,75}\brecorded\b/i.test(text))
    throw Error('Ambiguous instrument reference')

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', siteAddress)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)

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
  const noticeSource = await source(name)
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
