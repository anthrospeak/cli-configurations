import { load } from 'cheerio'

const text = (node) => node.text().replace(/\s+/g, ' ').trim()

function appraiserReport($, input) {
  const captures = input.captures.captures.filter((c) => c.name === 'appraiser')
  const request = captures[0]?.request
  const query = request?.multiValueQueryString
  const value = (label) => $('strong').filter((_, el) => text($(el)) === label)
  function field(label) {
    const match = value(label)
    if (match.length > 1) throw Error('Conflicting VCPA labels for ' + label)
    return text(match.parent().next())
  }
  const id = field('Parcel ID:')
  const key = field('Alternate Key:')
  if (
    captures.length !== 1 ||
    request?.method !== 'GET' ||
    request.url !== 'https://vcpa.vcgov.org/parcel/export' ||
    query?.report?.length !== 1 ||
    query.report[0] !== 'appraiser' ||
    query.altkey?.length !== 1 ||
    query.altkey[0] !== key ||
    $('input[id="altkey"]').length !== 1 ||
    $('input[id="altkey"]').attr('value') !== key ||
    !/^\d{7}$/.test(key) ||
    !/^\d{4}[A-Z0-9]{8}$/.test(id) ||
    /^0+$/.test(id)
  )
    throw Error('Invalid VCPA report identity')

  const useLabel = field('Property Use:')
  const use = useLabel.match(/^(\d{2})\d{2}\s*-/)?.[1]
  if ($('[id="section-description"]').length > 1) throw Error('Ambiguous VCPA property description')
  const legal = text(
    $('#section-description strong')
      .filter((_, el) => text($(el)) === 'Legal Description')
      .parent(),
  ).replace(/^Legal Description\s*/, '')
  const situsCell = value('Physical Address:').parent().next()
  if (situsCell.find('br').length) throw Error('Ambiguous VCPA situs')
  const situs = field('Physical Address:').toUpperCase()
  const parts = situs.match(
    /^([1-9]\d*[A-Z]?)\s+([^,]+),\s*([A-Z][A-Z .'-]*?)\s+(?:FL\s+)?(\d{5})(?:-(\d{4}))?$/,
  )
  if (
    !parts ||
    parts[4] === '00000' ||
    !/[A-Z]{2}/.test(parts[3]) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|NOT ASSIGNED|P\.?O\.? BOX)\b/.test(
      situs,
    )
  )
    throw Error('Missing or ambiguous VCPA physical address')
  const unitMatch = parts[2].match(
    /\s+(?:#\s*|(?:APT|UNIT|STE|SUITE)\.?\s+#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/,
  )
  const unit = unitMatch?.[1] ?? null
  if (unit && /^(?:0+|NA|TBD|NONE|UNKNOWN)$/.test(unit)) throw Error('Unsupported VCPA unit')
  const street = unitMatch ? parts[2].slice(0, unitMatch.index) : parts[2]
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || /\b(?:UNIT|APT|SUITE|STE|BLDG)\b/.test(street))
    throw Error('Ambiguous VCPA street or unit')
  if (use === '04' || use === '05' || /\b(?:CONDO(?:MINIUM)?|CO-?OP)\b/i.test(useLabel)) {
    const legalUnit = legal
      .toUpperCase()
      .match(
        /^(?:\d{1,2}-\d{1,2}-\d{1,2}\s+)?(?:UNIT|APARTMENT|APT)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/,
      )?.[1]
    if (!unit || (legalUnit && unit !== legalUnit)) throw Error('Missing or conflicting VCPA unit')
  }
  const tokens = street.split(/\s+/)
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = direction.test(tokens[0]) && tokens.length > 1 ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) && tokens.length > 1 ? tokens.pop() : null
  const suffix =
    /^(ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH)$/.test(
      tokens[tokens.length - 1],
    )
      ? tokens.pop()
      : null
  if (/\b(?:ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|RD|PL|WAY|TER|TRL)\s+\d+[A-Z]*$/.test(street))
    throw Error('Unlabeled second address or unit')
  if (!/[A-Z]/.test(tokens.join(' ')) || tokens.some((t) => direction.test(t)))
    throw Error('Ambiguous VCPA street name')
  const address = {
    street_number: parts[1],
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    city_name: parts[3],
    postal_code: parts[4],
    plus_four_postal_code: parts[5] || null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: unit,
    route_number: null,
  }
  return { id, request, field, address, use, legal }
}

function date(raw) {
  const m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  if (!m || m[3] === '0000') throw Error('Missing or malformed source date')
  const iso = m[3] + '-' + m[1] + '-' + m[2]
  const parsed = new Date(iso + 'T00:00:00Z')
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso)
    throw Error('Invalid calendar date')
  return iso
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const detail = load(await readCapture('mortgage'))
  const captures = input.captures.captures.filter((c) => c.name === 'mortgage')
  const request = captures[0]?.request
  const token = request?.multiValueQueryString?.ID
  if (
    captures.length !== 1 ||
    request?.method !== 'GET' ||
    request.url !== 'https://app02.clerk.org/or_m/view_details.aspx' ||
    token?.length !== 1 ||
    !/^[a-f0-9]+$/i.test(token[0])
  )
    throw Error('Invalid Clerk source')
  function clerkField(key, required = true) {
    const match = detail('[id="' + key + '"]')
    if (match.length > 1 || (required && !text(match)))
      throw Error('Missing or ambiguous Clerk ' + key)
    return text(match)
  }
  const instrument = clerkField('instr')
  const selected = input.captures.request_identifier
  const parcelText = clerkField('parcel').toUpperCase()
  if (
    !/^\d{10}$/.test(instrument) ||
    (selected != null && selected !== instrument) ||
    !/^\d{4}(?:[A-Z0-9]{8}|-[A-Z0-9]{2}-[A-Z0-9]{2}-[A-Z0-9]{4})$/.test(parcelText) ||
    clerkField('DocType') !== 'MORTGAGE' ||
    clerkField('DocStatus') !== 'VERIFIED'
  )
    throw Error('Expected a verified single-parcel mortgage')
  const id = parcelText.replace(/-/g, '')
  const recording = date(clerkField('Date'))
  const amount = clerkField('finance', false)
  if (amount && !/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(amount))
    throw Error('Unexpected mortgage finance amount')
  const finance = Number(amount.replace(/[$,]/g, ''))
  const book = clerkField('Book', false)
  const page = clerkField('ORPage', false)
  if ((book && !/^\d+$/.test(book)) || (page && !/^\d+$/.test(page)))
    throw Error('Invalid Clerk reference')

  const $ = load(await readCapture('appraiser'))
  const { id: parcel, address } = appraiserReport($, input)
  if (id !== parcel) throw Error('Clerk and VCPA parcel mismatch')
  const clerkUnit = clerkField('legal', false)
    .toUpperCase()
    .match(/^(?:UNIT|APARTMENT|APT)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/)?.[1]
  if (clerkUnit && clerkUnit !== address.unit_identifier)
    throw Error('Clerk and VCPA unit mismatch')
  const link = (type, from, to) =>
    writeRelationship({
      type,
      name: 'relationship_' + from + '_' + to,
      from,
      to,
    })
  for (const name of ['appraiser', 'mortgage']) {
    const request = input.captures.captures.find((c) => c.name === name).request
    const source = 'source_http_request_' + name
    await writeJson(source, request)
    if (input.capture_documents)
      await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
  async function entity(type, name, data) {
    await writeJson(name, data)
    const source = type === 'normalized_address' ? 'appraiser' : 'mortgage'
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }

  await entity('normalized_address', 'normalized_address', address)

  // Reverse names do not identify the originating lender or prove the note terms.
  await entity('loan', 'loan', {
    loan_identifier: '12127:' + instrument,
    recording_date: recording,
    loan_amount: finance > 0 ? finance : null,
    lender_name: null,
    borrower_count: null,
    condominium_rider_indicator: null,
    end_date: null,
    interest_rate_type: null,
    lien_priority_type: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    loan_term_months: null,
    mers_mortgage_identification_number: null,
    mortgage_type: null,
    note_amount: null,
    note_date: null,
    note_rate_percent: null,
    occupancy: null,
    planned_unit_development_rider_indicator: null,
    prepayment_penalty_indicator: null,
    property_address_as_written: null,
    trustee_name: null,
  })
  await entity('deed', 'deed', {
    deed_type: 'Mortgage',
    instrument_number: instrument,
    ...(book && { book }),
    ...(page && { page }),
  })
  await link('loan_has_deed', 'loan', 'deed')
  await entity('parcel', 'parcel', { parcel_identifier: id })
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_appraiser')
  await link('parcel_has_loan', 'parcel', 'loan')
  // Current appraiser situs is linked separately. The index does not quote the mortgage address.
  await link('loan_has_address', 'loan', 'normalized_address')
}
