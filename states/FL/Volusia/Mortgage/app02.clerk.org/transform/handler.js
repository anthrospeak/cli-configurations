import { load } from 'cheerio'

const text = (node) => node.text().replace(/\s+/g, ' ').trim()

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const detail = load(await readCapture('mortgage'))
  const instrument = text(detail('#instr'))
  const id = text(detail('#parcel')).toUpperCase().replace(/-/g, '')
  if (
    !/^\d{10}$/.test(instrument) ||
    !/^\d{4}[A-Z0-9]{8}$/.test(id) ||
    text(detail('#DocType')) !== 'MORTGAGE' ||
    text(detail('#DocStatus')) !== 'VERIFIED'
  )
    throw Error('Expected a verified single-parcel mortgage')

  const $ = load(await readCapture('appraiser'))
  const field = (label) =>
    text(
      $('strong:contains("' + label + '")')
        .first()
        .parent()
        .next(),
    )
  if (id !== field('Parcel ID:')) throw Error('Clerk and VCPA parcel mismatch')
  const link = (type, from, to) =>
    writeRelationship({
      type,
      name: 'relationship_' + from + '_' + to,
      from,
      to,
    })
  for (const name of ['appraiser', 'mortgage']) {
    const request = input.captures.captures.find((c) => c.name === name).request
    if (name === 'appraiser' && field('Alternate Key:') !== request.multiValueQueryString.altkey[0])
      throw Error('VCPA report key mismatch')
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

  const situs = field('Physical Address:').toUpperCase()
  const parts = situs.match(/^([^,]+),\s*([A-Z '-]+?)\s+(?:FL\s+)?(\d{5})(?:-(\d{4}))?$/)
  if (!parts) throw Error('Missing or ambiguous VCPA physical address')
  const street = parts[1].replace(/\s+(?:#|APT\s+|UNIT\s+)(\S+)$/, '')
  const tokens = street.split(/\s+/)
  const number = /^\d+[A-Z-]*$/.test(tokens[0]) ? tokens.shift() : null
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = direction.test(tokens[0]) && tokens.length > 1 ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) && tokens.length > 1 ? tokens.pop() : null
  const suffix =
    tokens.length > 1 &&
    /^(ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH)$/.test(
      tokens[tokens.length - 1],
    )
      ? tokens.pop()
      : null
  if (!tokens.length || tokens.some((t) => direction.test(t)))
    throw Error('Ambiguous VCPA street name')
  await entity('normalized_address', 'normalized_address', {
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    city_name: parts[2],
    postal_code: parts[3],
    plus_four_postal_code: parts[4] || null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: parts[1].match(/\s+(?:#|APT\s+|UNIT\s+)(\S+)$/)?.[1] || null,
    route_number: null,
  })

  const recording = text(detail('#Date')).match(/^(\d\d)\/(\d\d)\/(\d{4})$/)
  if (!recording) throw Error('Missing mortgage recording date')
  const amount = text(detail('#finance')).replace(/[$,]/g, '')
  if (amount && !/^\d+(\.\d{2})?$/.test(amount)) throw Error('Unexpected mortgage finance amount')
  const reverse = (detail('#revNames').html() || '').split(/<br\s*\/?>/i).filter((s) => s.trim())

  const party = text(detail('#revNames'))
  const nominee = /\bMERS\b|MORTGAGE ELECTRONIC REGISTRATION|\bNOMINEE\b/i.test(party)
  // The index supplies the recorded amount and reverse party. It does not contain the note terms.
  await entity('loan', 'loan', {
    loan_identifier: '12127:' + instrument,
    recording_date: recording[3] + '-' + recording[1] + '-' + recording[2],
    loan_amount: Number(amount) > 0 ? Number(amount) : null,
    lender_name: reverse.length === 1 && !nominee && party ? party : null,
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
  const book = text(detail('#Book'))
  const page = text(detail('#ORPage'))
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
