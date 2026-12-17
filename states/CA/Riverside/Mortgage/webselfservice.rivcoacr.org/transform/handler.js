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
  if (
    !['instrument', 'notice', 'situs'].every(
      (name) => captures.filter((c) => c.name === name).length === 1,
    )
  )
    throw Error('Mortgage requires recorder, trustee notice and parcel situs evidence')
  const notice = captures.find((c) => c.name === 'notice').request
  const index = captures.find((c) => c.name === 'instrument').request
  if (
    captures.length !== 3 ||
    notice?.method !== 'GET' ||
    index?.method !== 'GET' ||
    !/^https:\/\/legals\.hsjchronicle\.com\/notices\/ORD-[A-Z0-9]+$/.test(notice.url) ||
    !/^https:\/\/webselfservice\.rivcoacr\.org\/Web\/document\/DOC[\dA-Z-]+$/.test(index.url)
  )
    throw Error('Unexpected recorder or notice capture')
  const parcel = collateral(cheerio.load(await readCapture('notice')))
  if (parcel.number !== number || parcel.recorded !== recorded)
    throw Error('Notice instrument or recording date differs from recorder')
  const address = await situs(
    readCapture,
    parcel.apn,
    captures.find((c) => c.name === 'situs').request,
  )
  verifyAddress(address, parcel)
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
    trustee_name: parcel.trustee ?? null,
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
  // Only the explicit appointment identifies the trustee.
  if (/\b(?:INC|LLC|CORP|CORPORATION|BANK|LTD|LP|LLP)\b/i.test(parcel.trustee ?? ''))
    await addCompany(parcel.trustee, 'source_http_request_notice')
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

// Accept a single original deed and collateral description. Neither the
// trustee's office nor the auction venue identifies the mortgaged property.
function collateral($) {
  const body = $('pre')
  const text = body.text().replace(/\s+/g, ' ').trim()
  const recordings = [
    ...text.matchAll(
      /Deed of Trust recorded (\d{1,2})\/(\d{1,2})\/(\d{4}),? as Instrument No\. (\d{4}-\d{7})(?!\d)[^.;]{0,120}Recorder of Riverside County, California/gi,
    ),
  ]
  const ids = new Set(
    [...text.matchAll(/\bA\.?P\.?N\.?:\s*(\d{3}-\d{3}-\d{3})(?![-\d])/gi)].map((m) => m[1]),
  )
  const sites = [
    ...text.matchAll(
      /Street Address or other common designation of real property:\s*(\d[^,;]{1,120}),\s*CA(?:LIFORNIA)?\s+(\d{5})(?!\d)/gi,
    ),
  ]
  if (
    body.length !== 1 ||
    text.match(/NOTICE OF TRUSTEE['’]S SALE/gi)?.length !== 1 ||
    recordings.length !== 1 ||
    ids.size !== 1 ||
    sites.length !== 1
  )
    throw Error('Missing or ambiguous original deed, APN or collateral address')
  const [, month, day, year, number] = recordings[0]
  const recorded = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0')
  const trustors = /Trustor:\s*(.+?) Duly Appointed Trustee:/i.exec(text)?.[1]
  const trustee = /Duly Appointed Trustee:\s*(.{1,130}?)\s*Deed of Trust Recorded/i
    .exec(text)?.[1]
    ?.split(' FKA ')[0]
  const header = /Property Address:\s*([^,]+),\s*([^,]+),\s*CA (\d{5})/i.exec(text)
  return {
    apn: [...ids][0].replace(/-/g, ''),
    number,
    recorded,
    trustee,
    trustors,
    location: sites[0][1],
    zip: sites[0][2],
    header,
  }
}
function verifyAddress(site, parcel) {
  const suffixes = {
    STREET: 'ST',
    DRIVE: 'DR',
    LANE: 'LN',
    TRAIL: 'TRL',
    COURT: 'CT',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
  }
  const normalize = (s) =>
    s
      .toUpperCase()
      .replace(/\b(NORTH|SOUTH|EAST|WEST)\b/g, (word) => word[0])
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
    !site.city_name ||
    !parcel.location.toUpperCase().endsWith(site.city_name) ||
    normalize(parcel.location.slice(0, -site.city_name.length)) !== normalize(street) ||
    (parcel.header &&
      (normalize(parcel.header[1]) !== normalize(street) ||
        parcel.header[2].toUpperCase() !== site.city_name ||
        parcel.header[3] !== site.postal_code)) ||
    parcel.zip !== site.postal_code
  )
    throw Error('Notice street, city or ZIP differs from parcel situs')
}

async function situs(readCapture, id, request) {
  const filter = request?.multiValueQueryString?.where
  if (
    request?.method !== 'GET' ||
    request.url !==
      'https://gis.conserveriverside.com/arcgis/rest/services/PublicServices/Parcel_Info_Public/FeatureServer/0/query' ||
    filter?.length !== 1 ||
    filter[0] !== "apn='" + id + "'"
  )
    throw Error('Situs request does not identify this parcel')
  const { features, exceededTransferLimit } = JSON.parse(await readCapture('situs'))
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.apn !== id)
    throw Error('Mismatched situs parcel')
  const a = features[0].attributes
  const clean = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const direction = (value) =>
    /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(clean(value)) ? clean(value) : null
  const zip = clean(a.zip_code)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  // Riverside County Road Standards, street name signs, use TR for Trail.
  const suffix = clean(a.street_type) === 'TR' ? 'TRL' : clean(a.street_type)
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
