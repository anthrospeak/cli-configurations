import { load } from 'cheerio'

const clean = (s) => s.trim().toUpperCase().replace(/\s+/g, ' ')
function street(s) {
  const words = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    TRAIL: 'TRL',
    PLACE: 'PL',
  }
  return clean(s)
    .replace(/\./g, '')
    .replace(/\b[A-Z]+$/, (w) => words[w] || w)
}
function address(line, city, state, zip) {
  const parts = street(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'St Ave Way Ln Ct Dr Rd Hwy Blvd Cir Ter Trl Pl Pt Path Run Loop Pkwy Sq Aly Xing Cv Rdg Pass Bnd Grv Ext Walk Gln Hts'
      .split(' ')
      .find((v) => v.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(?:APT|STE|UNIT|SUITE)\b|#/.test(line) ||
    !/^[A-Z '\-]+$/.test(city) ||
    !/^\d{5}(-\d{4})?$/.test(zip)
  )
    throw Error('Incomplete or ambiguous address')
  return {
    country_code: 'US',
    state_code: state,
    city_name: city,
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    route_number: null,
    unit_identifier: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  async function emit(type, key, entity, src) {
    await writeJson(key, entity)
    await link(type + '_has_source_http_request', key, src)
  }
  const $ = load(await readCapture('parcel'), { xmlMode: true })
  const field = (k) =>
    $('Parcel > ' + k)
      .text()
      .trim()
  const id = field('TMS'),
    site = street(field('Address'))
  const req = request('parcel')
  if (
    !/^R\d{5}-\d\d-\d\d[A-Z]?$/.test(id) ||
    field('OptedOut') !== '0' ||
    req.url !== 'https://richlandmaps.com/apps/api/GetParcelData.php' ||
    req.multiValueQueryString.taxId.join() !== id
  )
    throw Error('Parcel or request mismatch')
  for (const value of [
    input.parcel?.parcel_identifier,
    input.parcel?.parcel_id,
    input.captures.request_identifier,
  ]) {
    if (
      value != null &&
      (typeof value !== 'string' ||
        value.trim().toUpperCase().replace(/^R/, '').replace(/-/g, '') !== id.slice(1).replace(/-/g, ''))
    )
      throw Error('Seed mismatch')
  }
  // GIS supplies the city/ZIP in its situs slug. Never borrow mailing locality.
  const slug = clean(field('Zillow_Addr')).match(/^(\d+[A-Z]?)-(.+?)-([A-Z '\-]+)-SC-(\d{5})$/)
  if (
    !slug ||
    street(slug[1] + ' ' + slug[2]) !== site ||
    street([field('Address_Nu'), field('Address_Di'), field('Address_Na')].join(' ')) !== site
  )
    throw Error('Conflicting GIS addresses')
  const situs = { ...address(site, slug[3], 'SC', slug[4]), county_name: 'Richland' }
  const parcelSource = await source('parcel')
  await emit('normalized_address', 'normalized_address', situs, parcelSource)
  const lookup = request('notices')
  if (
    lookup.url !== 'https://kershawhistory.com/wp-json/wp/v2/posts' ||
    lookup.multiValueQueryString.search.join() !== id.slice(1)
  )
    throw Error('Wrong publication search')
  const posts = JSON.parse(await readCapture('notices'))
  const loans = new Map()
  function date(text) {
    const [month, day, year] = text.replace(',', '').split(' ')
    const i =
      'January February March April May June July August September October November December'
        .toUpperCase()
        .split(' ')
        .indexOf(month.toUpperCase()) + 1
    const iso = year + '-' + String(i).padStart(2, '0') + '-' + day.padStart(2, '0')
    if (!i || new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso)
      throw Error('Invalid mortgage date')
    return iso
  }
  for (const post of posts) {
    if (
      !/^https:\/\/kershawhistory\.com\/\d{4}\/\d\d\/\d\d\/(public-notices|masters-sales)[a-z0-9%-]*\/$/i.test(
        post.link,
      )
    )
      continue
    const doc = load(post.content.rendered)
    // A page holds many unrelated actions. Require the mortgage, recording
    // clause, collateral TMS and property address together in one paragraph.
    doc('p').each((_, p) => {
      const text = doc(p).text().replace(/\s+/g, ' ').trim()
      if (!/foreclosure of a certain mortgage/i.test(text) || !text.includes(id.slice(1))) return
      const parcels = [...text.matchAll(/\bR?(\d{5}-\d{2}-\d{2}[A-Z]?)\b/gi)]
      if (!parcels.some((m) => m[1].toUpperCase() === id.slice(1))) return
      const addresses = [
        ...text.matchAll(
          /Property Address:\s*(\d[^:]{1,95}?,?\s+(?:SC|South Carolina)\s+\d{5}(?:-\d{4})?)/gi,
        ),
      ]
      if (
        parcels.length !== 1 ||
        addresses.length !== 1 ||
        !/(?:TMS(?:\/PIN)?|Parcel)\s*(?:No\.?|#)?\s*:?\s*R?\d{5}-\d{2}-\d{2}/i.test(text)
      )
        throw Error('Ambiguous mortgage collateral')
      const raw = addresses[0][1]
      const place = clean(raw)
        .replace(/,/g, '')
        .replace(/ SOUTH CAROLINA /, ' SC ')
      const tail = ' ' + situs.city_name + ' SC ' + situs.postal_code
      if (!place.endsWith(tail) || street(place.slice(0, -tail.length)) !== site)
        throw Error('Mortgage address conflict')
      // Stop at the original recording. Later assignments, modifications
      // and title deeds in the same paragraph have different references.
      const clause = text.match(
        /foreclosure of a certain mortgage(?: of real estate)? given by (.{1,150}?) to (.{1,240}?),? dated ([A-Za-z]+ \d{1,2}, \d{4}),? (?:and )?recorded (?:in the Office of the [^;]{1,110}? on |on )?([A-Za-z]+ \d{1,2}, \d{4}),? (?:in the Office of the [^;]{1,110}?, )?in (?:Mortgage )?Book ([A-Z]*\d+) at Page (\d+)/i,
      )
      if (
        !clause ||
        !/Richland County/i.test(text.slice(clause.index, clause.index + clause[0].length + 95)) ||
        clause.index > addresses[0].index
      )
        throw Error('Unverified original mortgage reference')
      const [, grantors, mortgagee, signed, recorded, book, page] = clause
      const lender = mortgagee
        .split(/as nominee for /i)
        .at(-1)
        .replace(/,? its successors and assigns, a certain mortgage$/i, '')
        .replace(/,$/, '')
      const parties = grantors.replace(/\s*\(\s*hereinafter,.*$/i, '').split(/ and /i)
      const recording = date(recorded)
      if (date(signed) > recording || /^Mortgage Electronic Registration Systems/i.test(lender))
        throw Error('Unresolved mortgage terms')
      const key = book + '/' + page
      const info = { book, page, recording, lender, parties, raw, signed }
      if (loans.has(key) && JSON.stringify(loans.get(key)) !== JSON.stringify(info))
        throw Error('Conflicting publications')
      loans.set(key, info)
    })
  }
  if (!loans.size) throw Error('No verified Richland mortgage in archive')
  const src = await source('notices')
  await emit('parcel', 'parcel', { parcel_identifier: id }, parcelSource)
  let index = 0
  for (const [reference, info] of loans) {
    index++
    const loan = 'loan_' + index,
      deed = 'deed_' + index
    // Richland identifies these instruments by book/page. No standalone
    // instrument number, principal, note date or current lien status is given.
    const record = {
      loan_identifier: '45079:' + reference,
      lender_name: info.lender,
      recording_date: info.recording,
      property_address_as_written: info.raw,
    }
    for (const field of 'borrower_count end_date lien_priority_type loan_amount loan_closing_date loan_purpose_type mortgage_type note_amount note_date note_rate_percent occupancy prepayment_penalty_indicator mers_mortgage_identification_number loan_term_months interest_rate_type trustee_name condominium_rider_indicator planned_unit_development_rider_indicator'.split(
      ' ',
    ))
      record[field] = null
    await emit('loan', loan, record, src)
    await emit('deed', deed, { deed_type: 'Mortgage', book: info.book, page: info.page }, src)
    if (index === 1) await link('loan_has_deed', loan, deed)
    await link('loan_has_address', loan, 'normalized_address')
    await link('parcel_has_loan', 'parcel', loan)
    // Named mortgagors need not all be obligors on the note.
    for (const [i, party] of info.parties.entries()) {
      const parsed = party.match(/^([A-Z][a-z]+)(?: ([A-Z][a-z]*\.?))? ([A-Z][a-z]+)$/)
      if (!parsed) continue
      const name = 'person_' + index + '_' + (i + 1)
      await emit(
        'person',
        name,
        {
          first_name: parsed[1],
          middle_name: parsed[2] ?? null,
          last_name: parsed[3],
          birth_date: null,
          prefix_name: null,
          suffix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        src,
      )
      await link('person_has_loan', name, loan)
    }
  }
}
