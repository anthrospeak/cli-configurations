import * as cheerio from 'cheerio'

// Bound each search to a single trustee notice. Do not read the trustee's
// sale location, estimated payoff or sale date as loan terms.
function findDeed(html, instrument, apn) {
  const text = cheerio.load(html)('body').text().replace(/\s+/g, ' ')
  const found = []
  for (const block of text.split(/(?=A\.P\.N\. \d{4}-\d{3}-\d{2}-0-000 NOTICE OF TRUSTEE)/i)) {
    const head =
      /^A\.P\.N\. (\d{4}-\d{3}-\d{2}-0-000) NOTICE OF TRUSTEE['’]S SALE\. YOU ARE IN DEFAULT UNDER A DEED OF TRUST DATED /i.exec(
        block,
      )
    if (!head || head[1].replace(/-/g, '') !== apn + '0000') continue
    const entry = block.split(/The undersigned Trustee disclaims/i)[0]
    const stamp =
      /Duly Appointed Trustee: (National Default Servicing Corporation) Recorded (\d{2})\/(\d{2})\/(\d{4}) as Instrument No\. (\d{4}-\d{7}) \(or Book, Page\) of the Official Records of San Bernardino County, CA\./i.exec(
        entry,
      )
    const tail =
      /Street Address or other common designation of real property: (.{1,130}?) A\.P\.N\.: (\d{4}-\d{3}-\d{2}-0-000)\s*$/i.exec(
        entry,
      )
    if (stamp?.[5].replace('-', '') !== instrument || tail?.[2] !== head[1]) continue
    const date = stamp[4] + '-' + stamp[2] + '-' + stamp[3]
    if (
      !instrument.startsWith(stamp[4]) ||
      !Number.isFinite(Date.parse(date)) ||
      !new Date(date).toISOString().startsWith(date)
    )
      throw Error('Invalid recording date')
    found.push({ date, trustee: stamp[1], address: tail[1] })
  }
  if (found.length !== 1) throw Error('Missing or ambiguous recorded deed of trust')
  return found[0]
}

function canonical(value) {
  const abbreviations = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    AVENUE: 'AVE',
    STREET: 'ST',
    DRIVE: 'DR',
    PLACE: 'PL',
    ROAD: 'RD',
    LANE: 'LN',
    COURT: 'CT',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
  }
  return value
    .toUpperCase()
    .replace(/[.,]/g, '')
    .replace(/(\d{5})-\d{4}$/, '$1')
    .replace(/\b[A-Z]+\b/g, (word) => abbreviations[word] ?? word)
    .replace(/\s+/g, ' ')
    .trim()
}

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
  return {
    street_number: text(number),
    street_pre_directional_text: /^(N|S|E|W|NE|NW|SE|SW)$/.test(text(direction))
      ? text(direction)
      : null,
    street_name: street && !/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(street) ? street : null,
    street_suffix_type: suffixes.find((s) => s.toUpperCase() === type) ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town && /^[A-Z '-]+$/.test(town) ? town : null,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = name === 'parcel' ? 'source_http_request_parcel' : 'source_http_request_notice'
    const request = input.captures.captures.find((c) => c.name === name).request
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const [notice, parcel] = input.captures.captures
  const id = /^deed-(\d{11})-(\d{9})$/.exec(notice.name)
  if (
    !id ||
    !notice.request.url.startsWith('https://sbcsentinel.com/') ||
    parcel.name !== 'parcel' ||
    !parcel.request.url.startsWith(
      'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query',
    )
  )
    throw Error('Expected Sentinel and county parcel captures')
  const [, instrument, apn] = id
  const deed = findDeed(await readCapture(notice.name), instrument, apn)
  const data = JSON.parse(await readCapture('parcel'))
  const p = data.features[0]?.attributes
  if (
    data.features.length !== 1 ||
    p.APN !== apn ||
    parcel.request.multiValueQueryString.where[0] !== "APN='" + apn + "'"
  )
    throw Error('County APN mismatch')
  const situs = [
    p.SITUS_NBR,
    p.SITUS_PREDIR,
    p.SITUS_NAME,
    p.SITUS_TYPE,
    p.SITUS_CITY,
    'CA',
    p.SITUS_ZIP,
  ]
    .filter(Boolean)
    .join(' ')
  if (
    !p.SITUS_NBR ||
    !p.SITUS_NAME ||
    !p.SITUS_CITY ||
    !/^\d{5}$/.test(p.SITUS_ZIP) ||
    canonical(situs) !== canonical(deed.address)
  )
    throw Error('Collateral address disagrees with county situs')
  const newspaper = await source(notice.name)
  const county = await source('parcel')
  await writeJson('parcel', { parcel_identifier: apn })
  await writeJson(
    'normalized_address',
    address(p.SITUS_NBR, p.SITUS_PREDIR, p.SITUS_NAME, p.SITUS_TYPE, p.SITUS_CITY, p.SITUS_ZIP),
  )
  await writeJson('deed', { instrument_number: instrument, deed_type: 'Deed of Trust' })
  await writeJson('loan', {
    loan_identifier: '06071:' + instrument,
    recording_date: deed.date,
    lender_name: null,
    // Duly appointed trustee in this notice, possibly a successor.
    trustee_name: deed.trustee,
    loan_amount: null,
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
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_source_http_request', 'loan', newspaper)
  await link('deed_has_source_http_request', 'deed', newspaper)
  await link('parcel_has_source_http_request', 'parcel', county)
  await link('normalized_address_has_source_http_request', 'normalized_address', county)
}
