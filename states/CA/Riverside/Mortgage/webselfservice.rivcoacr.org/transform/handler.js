import * as cheerio from 'cheerio'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('instrument'))
  const type = $('#documentIndexingInformation > ul li.ui-li-static').first().text().trim()
  const cells = $('#documentPresentation td')
  const number = /Document Number:\s*(\d{4}-\d{7})\s*$/.exec(cells.eq(0).text())?.[1]
  const date = /Recording Date:\s*(\d\d)\/(\d\d)\/(\d{4})/.exec(cells.eq(1).text())
  if (type !== 'DEED OF TRUST' || !number || !date)
    throw Error('Unrecognized trust deed index entry')

  const captures = input.captures.captures
  const recorded = date[3] + '-' + date[1] + '-' + date[2]
  const parcel = captures.some((c) => c.name === 'notice' || c.name === 'situs')
    ? collateral(cheerio.load(await readCapture('notice')), number, recorded)
    : null
  await writeJson('loan', {
    loan_identifier: '06065:' + number,
    recording_date: recorded,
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
    trustee_name: parcel?.trustee ?? null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('deed', { instrument_number: number, deed_type: 'Deed of Trust' })

  const link = (type, from, to) => writeRelationship({ type, name: from + '_has_' + to, from, to })
  for (const { name, request } of captures) {
    const source = name === 'instrument' ? 'source_http_request' : 'source_http_request_' + name
    await writeJson(source, request)
    if (input.capture_documents)
      await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }

  // An indexed grantee can be a nominee. Keep the association without
  // assigning a lender role or treating the index as the promissory note.
  const companies = new Map()
  const addCompany = async (name, source) => {
    const key = name.toUpperCase()
    if (!companies.has(key)) {
      const entity = 'company_' + (companies.size + 1)
      companies.set(key, entity)
      await writeJson(entity, { name, sunbiz_document_number: null })
      await link('company_has_loan', entity, 'loan')
    }
    await link('company_has_source_http_request', companies.get(key), source)
  }
  for (const name of indexedNames($, 'Grantee:')) {
    if (/\b(?:INC|LLC|CORP|CORPORATION|BANK|LTD|LP|LLP)\b/i.test(name))
      await addCompany(name, 'source_http_request')
  }
  if (parcel) {
    const address = await situs(readCapture, parcel.apn)
    verifyAddress(address, parcel)
    // Only an explicit appointment establishes the trustee role. A notice
    // signed by a servicing company identifies a party but not its exact role.
    if (parcel.trustee || parcel.signer)
      await addCompany(parcel.trustee || parcel.signer, 'source_http_request_notice')
    let count = 0
    for (const name of indexedNames($, 'Grantor:')) {
      const person = confirmedGrantor(name, parcel.trustors)
      if (!person) continue
      const entity = 'person_' + ++count
      await writeJson(entity, person)
      await link('person_has_loan', entity, 'loan')
      await link('person_has_source_http_request', entity, 'source_http_request')
      await link('person_has_source_http_request', entity, 'source_http_request_notice')
    }
    await writeJson('normalized_address', address)
    await writeJson('parcel', { parcel_identifier: parcel.apn })
    await link('parcel_has_loan', 'parcel', 'loan')
    await link('parcel_has_source_http_request', 'parcel', 'source_http_request_notice')
    await link('loan_has_source_http_request', 'loan', 'source_http_request_notice')
    await link(
      'normalized_address_has_source_http_request',
      'normalized_address',
      'source_http_request_situs',
    )
  } else {
    // Standalone index entries have only a recording jurisdiction.
    await writeJson('normalized_address', {
      county_name: 'Riverside',
      state_code: 'CA',
      country_code: 'US',
      city_name: null,
      street_number: null,
      street_name: null,
      street_suffix_type: null,
      route_number: null,
      street_pre_directional_text: null,
      street_post_directional_text: null,
      unit_identifier: null,
      postal_code: null,
      plus_four_postal_code: null,
    })
  }
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_source_http_request', 'loan', 'source_http_request')
  await link('deed_has_source_http_request', 'deed', 'source_http_request')
}

function indexedNames($, label) {
  const names = new Set()
  $('#documentIndexingInformation td').each((_, cell) => {
    if ($(cell).find('strong').first().text().trim() !== label) return
    const values = $(cell).children('div').eq(1)
    const entries = values.find('li')
    for (const node of (entries.length ? entries : values).toArray()) {
      const name = $(node).text().replace(/\s+/g, ' ').trim()
      if (name) names.add(name)
    }
  })
  return names
}

// The index uses surname-first order. Only split simple names independently
// corroborated in given-name order in the notice's trustor clause.
function confirmedGrantor(name, clause) {
  if (!clause) return null
  const parts = /^([A-Z]+) ([A-Z]+)(?: ([A-Z]))?(?: (JR|SR|II|III|IV))?$/.exec(name)
  if (!parts) return null
  const [, last, first, middle, suffix] = parts
  const full = [first, middle, last, suffix].filter(Boolean).join(' ')
  const normalized = clause.toUpperCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ')
  if (!(' ' + normalized + ' ').includes(' ' + full + ' ')) return null
  const title = (word) => (word ? word[0] + word.slice(1).toLowerCase() : null)
  return {
    first_name: title(first),
    middle_name: middle ?? null,
    last_name: title(last),
    prefix_name: null,
    suffix_name: suffix === 'JR' ? 'Jr.' : suffix === 'SR' ? 'Sr.' : (suffix ?? null),
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}

// Link the original instrument, never a later modification, default notice,
// or the address of the auction venue. Only accept single-parcel notices.
function collateral($, number, recorded) {
  const body = $('p[itemprop="description"]')
  const text = body.text().replace(/\s+/g, ' ').trim()
  if (
    body.length !== 1 ||
    !/NOTICE OF TRUSTEE['’]S SALE/i.test(text) ||
    !/Recorder of Riverside County/i.test(text) ||
    !/Deed of Trust/i.test(text)
  )
    throw Error('Expected a Riverside trustee sale notice')
  const recordings = [
    ...text.matchAll(
      /(?:Deed of Trust recorded |Recorded: )(\d{1,2})\/(\d{1,2})\/(\d{4}) as Instrument No\. (\d{4}-\d{7})\b/gi,
    ),
  ]
  if (recordings.length !== 1) throw Error('Ambiguous original trust deed')
  const [, month, day, year, instrument] = recordings[0]
  if (
    instrument !== number ||
    year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0') !== recorded
  )
    throw Error('Notice instrument or recording date differs from recorder')
  const ids = [
    ...text.matchAll(
      /(?:\bAPN:|Assessor['’]s Parcel No\.\s*:)\s*(\d{3}-\d{3}-\d{3})(?= (?:NOTICE OF TRUSTEE|All bidders|Legal Description))/gi,
    ),
  ]
  const addresses = [
    ...text.matchAll(
      /(?:purported to be: |purported property address is: )([^,]+), ([^,]+), CA (\d{5})(?:-\d{4})? (?=The undersigned|Assessor['’]s Parcel)/gi,
    ),
  ]
  if (ids.length !== 1 || addresses.length !== 1) throw Error('Missing or ambiguous collateral')

  const trustee =
    /, ([A-Z][A-Z .&'-]+(?:CORP|INC|LLC|CORPORATION)), as duly appointed trustee under and pursuant to Deed of Trust recorded /i.exec(
      text,
    )?.[1]
  const signature = /Date: ([A-Z][A-Z .&'-]+(?:CORP|INC|LLC|CORPORATION)) \d+ /i.exec(text)?.[1]
  const signer = signature && text.includes(signature + ' TS No.') ? signature : null
  const trustors = /(?:executed by: |Trustor\(s\): )(.+?) (?:WILL SELL|Recorded: )/i.exec(text)?.[1]
  return {
    trustee,
    signer,
    trustors,
    apn: ids[0][1].replace(/-/g, ''),
    street: addresses[0][1],
    city: addresses[0][2],
    zip: addresses[0][3],
  }
}

function verifyAddress(site, parcel) {
  const suffixes = {
    STREET: 'ST',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
  }
  const normalize = (s) =>
    s
      .toUpperCase()
      .replace(/\./g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b[A-Z]+$/, (word) => suffixes[word] ?? word)
  const street = [
    site.street_number,
    site.street_pre_directional_text,
    site.street_name,
    site.street_suffix_type,
    site.street_post_directional_text,
  ]
    .filter(Boolean)
    .join(' ')
  if (
    !site.street_number ||
    !site.street_name ||
    site.unit_identifier ||
    normalize(parcel.street) !== normalize(street) ||
    parcel.city.toUpperCase() !== site.city_name ||
    parcel.zip !== site.postal_code
  )
    throw Error('Notice street, city or ZIP differs from parcel situs')
}

async function situs(readCapture, id) {
  const { features } = JSON.parse(await readCapture('situs'))
  if (features?.length !== 1 || features[0].attributes.apn !== id)
    throw Error('Mismatched situs parcel')
  const a = features[0].attributes
  const clean = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const direction = (value) =>
    /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(clean(value)) ? clean(value) : null
  const zip = clean(a.zip_code)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  const suffix = clean(a.street_type)
  const types =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'.split(
      ' ',
    )
  const city = clean(a.city)
  return {
    street_number: clean(a.street_number),
    street_pre_directional_text: direction(a.street_predirection),
    street_name: clean(a.street_name),
    street_suffix_type: types.find((type) => type.toUpperCase() === suffix) ?? null,
    street_post_directional_text: direction(a.street_suffix),
    unit_identifier: clean(a.unit_number),
    route_number: null,
    city_name: city && /^[A-Z '-]+$/.test(city) ? city : null,
    county_name: 'Riverside',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
  }
}
