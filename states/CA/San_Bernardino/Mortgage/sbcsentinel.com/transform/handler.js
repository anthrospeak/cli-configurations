import * as cheerio from 'cheerio'

// Search only within one trustee notice. Require the same APN in the
// heading and collateral clause, not the location of the auction.
function deeds(post, cheerio) {
  if (!/^https:\/\/sbcsentinel\.com\/20\d\d\/\d\d\/[a-z0-9-]*legal[a-z0-9-]*\/$/.test(post.link))
    return []
  const $ = cheerio.load(post.content.rendered.replace(/<br\b[^>]*>/gi, ' '))
  const text = $('body').text().replace(/\s+/g, ' ')
  const records = []
  const sections = text.split(/NOTICE OF TRUSTEE['’]S SALE/i)
  for (let i = 1; i < sections.length; i++) {
    const section = sections[i].split(/The undersigned Trustee disclaims/i)
    if (section.length < 2) continue
    const entry = section[0]
    const head =
      /^.{0,140}?A\.P\.N\. (\d{4}-\d{3}-\d{2}-0-000) YOU ARE IN DEFAULT UNDER A DEED OF TRUST DATED /i.exec(
        entry,
      )
    const apn =
      head?.[1] ??
      (/^\. YOU ARE IN DEFAULT UNDER A DEED OF TRUST DATED /i.test(entry)
        ? /A\.P\.N\. (\d{4}-\d{3}-\d{2}-0-000) $/i.exec(sections[i - 1])?.[1]
        : null)
    if (!apn || (entry.match(/Duly Appointed Trustee:/gi) ?? []).length !== 1) continue
    const stamp =
      /Duly Appointed Trustee: National Default Servicing Corporation Recorded (\d{2})\/(\d{2})\/(\d{4}) as Instrument No\. (\d{4}-\d{7}) \(or Book, Page\) of the Official Records of San Bernardino County, (?:CA|California)\./i.exec(
        entry,
      )
    const tail =
      /Street Address or other common designation of real property: (.{1,130}?) A\.P\.N\.: (\d{4}-\d{3}-\d{2}-0-000)\s*$/i.exec(
        entry,
      )
    if (!stamp || tail?.[2] !== apn || !stamp[4].startsWith(stamp[3])) continue
    const signed = /DEED OF TRUST DATED (\d{1,2})\/(\d{1,2})\/(\d{4})\b/i.exec(entry)
    if (!signed) continue
    const deedDate = signed[3] + '-' + signed[1].padStart(2, '0') + '-' + signed[2].padStart(2, '0')
    const date = stamp[3] + '-' + stamp[1] + '-' + stamp[2]
    if (
      !Number.isFinite(Date.parse(deedDate)) ||
      !new Date(deedDate).toISOString().startsWith(deedDate) ||
      deedDate > date ||
      !Number.isFinite(Date.parse(date)) ||
      !new Date(date).toISOString().startsWith(date) ||
      !/^\d{4}-\d\d-\d\dT/.test(post.date) ||
      date > post.date.slice(0, 10)
    )
      continue
    records.push({
      instrument: stamp[4].replace('-', ''),
      apn: apn.replace(/-/g, '').slice(0, 9),
      date,
      address: tail[1],
    })
  }
  return records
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

const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

function parcelEvidence(data, request) {
  const p = data.features?.[0]?.attributes
  const where = request.multiValueQueryString?.where
  if (
    request.method !== 'GET' ||
    request.url !== parcels ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    typeof p?.APN !== 'string' ||
    !/^\d{9}$/.test(p.APN) ||
    where?.length !== 1 ||
    where[0] !== "APN='" + p.APN + "'"
  )
    throw Error('Parcel mismatch')
  const situs = address(
    p.SITUS_NBR,
    p.SITUS_PREDIR,
    p.SITUS_NAME,
    p.SITUS_TYPE,
    p.SITUS_CITY,
    p.SITUS_ZIP,
  )
  // The component fields have no separate unit. Reject extra text in the full situs.
  const full = [
    situs.street_number,
    situs.street_pre_directional_text,
    situs.street_name,
    situs.street_suffix_type,
    situs.city_name,
    'CA',
    text(p.SITUS_ZIP),
  ]
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
  if (
    text(p.SITUS_ADDRESS)?.toUpperCase().replace(/\s+/g, ' ') !== full ||
    text(p.SITUS_UNIT) ||
    text(p.SITUS_APT) ||
    text(p.SITUS_POSTDIR)
  )
    throw Error('Parcel situs has conflicting or unparsed components')
  return { situs, apn: p.APN, p, centroid: data.features[0].centroid }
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
  const id = /^deed-(\d{11})$/.exec(notice.name)
  const post = JSON.parse(await readCapture(notice.name))
  if (
    !id ||
    notice.request.method !== 'GET' ||
    !Number.isSafeInteger(post.id) ||
    notice.request.url !== 'https://sbcsentinel.com/wp-json/wp/v2/posts/' + post.id ||
    parcel.name !== 'parcel' ||
    input.captures.captures.length !== 2 ||
    input.captures.request_identifier !== post.id + ':' + id[1]
  )
    throw Error('Unexpected Sentinel input')
  const found = deeds(post, cheerio).filter((d) => d.instrument === id[1])
  if (found.length !== 1) throw Error('Missing or ambiguous recorded deed of trust')
  const deed = found[0]
  const { instrument, apn } = deed
  const countyParcel = parcelEvidence(JSON.parse(await readCapture('parcel')), parcel.request)
  if (
    apn !== countyParcel.apn ||
    canonical(countyParcel.p.SITUS_ADDRESS) !== canonical(deed.address)
  )
    throw Error('Collateral APN or address disagrees with county situs')
  const newspaper = await source(notice.name)
  const county = await source('parcel')
  await writeJson('parcel', { parcel_identifier: apn })
  await writeJson('normalized_address', countyParcel.situs)
  await writeJson('deed', { instrument_number: instrument, deed_type: 'Deed of Trust' })
  await writeJson('loan', {
    loan_identifier: '06071:' + instrument,
    recording_date: deed.date,
    lender_name: null,
    // The sale trustee may be a successor to the original deed trustee.
    trustee_name: null,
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
