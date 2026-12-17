import * as cheerio from 'cheerio'
function iso(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Missing recording date')
  const d = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (new Date(d).toISOString().slice(0, 10) !== d) throw Error('Invalid recording date')
  return d
}
function collateral($, apn, site, number, recorded) {
  const body = $('p[itemprop="description"]')
  const text = body.text().replace(/\s+/g, ' ').trim()
  if (body.length !== 1 || (text.match(/NOTICE OF TRUSTEE['’]S SALE/gi) || []).length !== 1)
    throw Error('Expected a single trustee notice')
  const stamps = [
    ...text.matchAll(
      /Deed of Trust recorded ([\d/]+) as Instrument No\. (\d{13}) (?:in book ---, page--- and )?of Official Records in the office of the (?:County )?Recorder of Orange County, (?:State of )?California/gi,
    ),
  ]
  if (
    (text.match(/Instrument No\.\s*\d+/gi) || []).length !== 1 ||
    stamps.length !== 1 ||
    stamps[0][2] !== number ||
    iso(stamps[0][1]) !== recorded
  )
    throw Error('Notice differs from recorder instrument or date')
  const ids = [...text.matchAll(/\bA\.?P\.?N\.?:\s*(\d{3}-\d{3}-\d{2})\b/gi)]
  const addresses = [
    ...text.matchAll(
      /(?:Property Address: |common designation of real property: |purported to be: )([^,]+), ([^,]+), CA (\d{5})(?=\.? )/gi,
    ),
  ]
  const western = text.includes('Duly Appointed Trustee: Western Progressive, LLC')
  const clear = text.includes('CLEAR RECON CORP, as duly appointed trustee')
  const expect = western ? 2 : 1
  if (
    western === clear ||
    (text.match(/\bA\.?P\.?N\.?:/gi) || []).length !== expect ||
    ids.length !== expect ||
    addresses.length !== expect ||
    ids.some((m) => m[1].replace(/-/g, '') !== apn) ||
    [...text.matchAll(/\b\d{3}-\d{3}-\d{2}\b/g)].some((m) => m[0].replace(/-/g, '') !== apn)
  )
    throw Error('Ambiguous trustee or parcel')
  const abbreviations = {
    WEST: 'W',
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    DRIVE: 'DR',
    STREET: 'ST',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    COURT: 'CT',
    ROAD: 'RD',
    PLACE: 'PL',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
  }
  const street = (s) =>
    s
      .toUpperCase()
      .trim()
      .replace(/^(\d+) (NORTH|SOUTH|WEST|EAST) /, (_, n, d) => n + ' ' + abbreviations[d] + ' ')
      .replace(/ [A-Z]+$/, (w) => ' ' + (abbreviations[w.trim()] ?? w.trim()))
  if (
    site.Unit?.trim() ||
    addresses.some(
      ([, line, city, zip]) =>
        street(line) !== site.Address.trim() ||
        city.toUpperCase() !== site.City.trim() ||
        zip !== site.ZipCode,
    )
  )
    throw Error('Collateral address differs from county situs')
  const trustors = /(?:Trustor: |executed by: )(.+?) (?:Duly Appointed Trustee:|WILL SELL)/i.exec(
    text,
  )?.[1]
  return { trustors, trustee: western ? 'Western Progressive, LLC' : 'CLEAR RECON CORP' }
}

// RecorderWorks indexes people surname first. Preserve organizations as
// indexed and do not treat beneficiaries or nominees as named lenders.
function party(raw) {
  const name = raw.trim().replace(/\s+(?:TR|BFC|EST|ADMR)$/, '')
  if (/\b(?:INC|CORP|CORPORATION|LP|LLC|FCU|BANK|BK|CO|LTD|LLP|FSB|MORTGAGE|MTG)\b/.test(name))
    return ['company', { name, sunbiz_document_number: null }]
  const parts = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
  if (
    !parts ||
    /\b(?:TRUST|TR|FAMILY|ASSOCIATION|GROUP|COMPANY|SERVICES|JR|SR|II|III)\b/.test(name)
  )
    return null
  const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
  return [
    'person',
    {
      first_name: title(parts[2]),
      last_name: title(parts[1]),
      middle_name: title(parts[3]),
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function parties($, element) {
  return $(element)
    .find('.GrtContainer p,.GrteeContainer p,.GrGrteeContainer p')
    .toArray()
    .map((node) => $(node).text().trim())
    .filter(Boolean)
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.ASSESSMENT_NO
  if (
    !/^\d{3}-\d{3}-\d{2}$/.test(id) ||
    data.exceededTransferLimit ||
    data.features.length !== 1 ||
    request('parcel').multiValueQueryString.where[0] !== "ASSESSMENT_NO='" + id + "'"
  )
    throw Error('Ambiguous or mismatched APN')
  const apn = id.replace(/-/g, '')
  for (const raw of [
    input.parcel?.parcel_identifier,
    input.property?.parcel_identifier,
    input.parcel_id,
  ]) {
    if (raw != null && raw !== id && raw !== apn) throw Error('Seed APN mismatch')
  }
  const { x, y } = feature.centroid
  const points = JSON.parse(await readCapture('situs'))
  const matches = points.features.filter(
    ({ attributes: a }) =>
      [a.Address?.trim(), a.City?.trim()].join(' ') === row.SITE_ADDRESS.trim(),
  )
  const site = matches[0]?.attributes
  if (
    points.exceededTransferLimit ||
    matches.length !== 1 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    request('situs').multiValueQueryString.geometry[0] !== x + ',' + y ||
    site.StateAbbr !== 'CA' ||
    !/^\d{5}$/.test(site.ZipCode) ||
    site.Unit?.trim() ||
    site.Address.trim() !== site.AddressNumber + ' ' + site.StreetName.trim()
  )
    throw Error('Missing, multi-unit or conflicting address point')
  const parts = site.StreetName.trim().split(/\s+/)
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 2 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'
      .split(' ')
      .find((v) => v.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  if (!parts.length || parts.some((s) => direction.test(s))) throw Error('Ambiguous street')
  const address = {
    country_code: 'US',
    state_code: 'CA',
    county_name: 'Orange',
    city_name: site.City.trim(),
    street_number: String(site.AddressNumber),
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    postal_code: site.ZipCode,
    plus_four_postal_code: null,
    unit_identifier: null,
    route_number: null,
  }
  for (const seed of [input.address, input.normalized_address]) {
    if (!seed) continue
    for (const [k, v] of Object.entries(address))
      if (seed[k] != null && String(seed[k]).trim().toUpperCase() !== String(v ?? '').toUpperCase())
        throw Error('Seed address mismatch: ' + k)
  }
  const gis = await source('parcel')
  const point = await source('situs')
  await writeJson('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', gis)
  await link('normalized_address_has_source_http_request', 'normalized_address', point)

  const $ = cheerio.load(await readCapture('instrument'))
  const entry = $('.searchResultRow')
  const number = entry.find('#EntityTitleDocNum_docNumber').text().trim()
  if (
    $('#BookingDocNum1_fromDocNum').text().trim() !== number ||
    $('#BookingDocNum1_toDocNum').text().trim() !== number ||
    entry.length !== 1 ||
    $('span#SearchResultsTitle1_resultCount').text().trim() !== '1' ||
    entry.find('.DocTypeContainer p').text().trim() !== 'TRUST DEED' ||
    !/^\d{13}$/.test(number) ||
    request('instrument').body !==
      'FromDocNum=' +
        number +
        '&ToDocNum=' +
        number +
        '&ERetrievalGroup=1&SearchMode=2&IsNewSearch=true'
  )
    throw Error('Missing or mismatched trust deed')
  const recorded = iso(entry.find('#recDate').text().trim())
  const notice = collateral(cheerio.load(await readCapture('notice')), apn, site, number, recorded)
  const index = await source('instrument')
  const publication = await source('notice')
  await writeJson('parcel', { parcel_identifier: id })
  await link('parcel_has_source_http_request', 'parcel', gis)
  await link('parcel_has_source_http_request', 'parcel', publication)
  await writeJson('deed', { instrument_number: number, deed_type: 'Deed of Trust' })
  // Notice dates the security instrument, not the note. The auction balance
  // includes costs and is not principal. No current lien status is established.
  await writeJson('loan', {
    loan_identifier: '06059:' + number,
    recording_date: recorded,
    trustee_name: notice.trustee,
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
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await link('loan_has_deed', 'loan', 'deed')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_address', 'loan', 'normalized_address')
  for (const src of [index, publication]) {
    await link('loan_has_source_http_request', 'loan', src)
    await link('deed_has_source_http_request', 'deed', src)
  }
  const people = new Map()
  for (const name of [...parties($, entry), notice.trustee.toUpperCase()]) {
    const parsed = party(name)
    if (!parsed) continue
    const [kind, data] = parsed
    if (people.has(JSON.stringify(data))) continue
    const key = kind + '_' + (people.size + 1)
    people.set(JSON.stringify(data), key)
    await writeJson(key, data)
    await link(kind + '_has_loan', key, 'loan')
    const trustee = name === notice.trustee.toUpperCase()
    if (!trustee) await link(kind + '_has_source_http_request', key, index)
    const trustor =
      kind === 'person' &&
      (
        ' ' +
        notice.trustors?.toUpperCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ') +
        ' '
      ).includes(
        ' ' +
          [data.first_name, data.middle_name, data.last_name]
            .filter(Boolean)
            .join(' ')
            .toUpperCase() +
          ' ',
      )
    if (trustor || trustee) await link(kind + '_has_source_http_request', key, publication)
  }
}
