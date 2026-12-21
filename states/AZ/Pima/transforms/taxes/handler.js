import { load } from 'cheerio'

// Restrict the split to a full platted description with a single lot.
function plat(legal) {
  return /^([A-Z][A-Z0-9 .&'-]+?)\s+LOT\s+(\d+[A-Z]?)(?:\s+(?:BLK|BLOCK)\s+([A-Z0-9]+))?$/i.exec(
    legal?.trim(),
  )
}

// Parse only the situs printed on this record. No city or ZIP is inferred.
function normalize(raw, separateUnit) {
  const suffixes = {
    RD: 'Rd',
    TE: 'Ter',
    TER: 'Ter',
    PW: 'Pkwy',
    BV: 'Blvd',
    LOOP: 'Loop',
    SQ: 'Sq',
    CV: 'Cv',
    PT: 'Pt',
    PASS: 'Pass',
    ST: 'St',
    AV: 'Ave',
    AVE: 'Ave',
    BL: 'Blvd',
    BLVD: 'Blvd',
    DR: 'Dr',
    WY: 'Way',
    WAY: 'Way',
    LN: 'Ln',
    CT: 'Ct',
    PL: 'Pl',
    CI: 'Cir',
    CIR: 'Cir',
    TR: 'Trl',
    TRL: 'Trl',
    LP: 'Loop',
    PKWY: 'Pkwy',
    HY: 'Hwy',
    HWY: 'Hwy',
  }

  const clean = (s) =>
    String(s ?? '')
      .toUpperCase()
      .replace(/\./g, '')
      .trim()
      .replace(/\s+/g, ' ')
  const line = clean(raw)
  const unitPattern = /(?:,?\s+)(?:UNIT\s+|APT\s+|STE\s+|SUITE\s+|#\s*)([A-Z0-9-]+)$/
  const printed = unitPattern.exec(line)?.[1]
  const unit = clean(separateUnit).replace(/^(?:UNIT |APT |STE |SUITE |#\s*)/, '')
  if ((unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) || (printed && unit && printed !== unit))
    return null
  const words = line.replace(unitPattern, '').split(' ')
  const number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    words.length > 1 && Object.hasOwn(suffixes, words.at(-1)) ? suffixes[words.pop()] : null
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '\-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNKNOWN|NOT ASSIGNED|NONE|TBD|NA|UNASSIGNED|UNNAMED|VACANT|UNIT|APT|STE|SUITE|PO BOX)\b/.test(
      street,
    ) ||
    words.some((word) => dir.test(word)) ||
    (!suffix && words.length === 1 && Object.hasOwn(suffixes, street)) ||
    words.slice(1).some((word) => Object.hasOwn(suffixes, word))
  )
    return null
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: printed || unit || null,
    route_number: null,
    city_name: null,
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const $ = load(await readCapture('inquiry'))
  const id = $('h4 b').first().text().trim()
  if (!/^\d{8}[A-Z0-9]$/.test(id)) return reject('INVALID_PARCEL_ID')
  const recordsCaptured = input.captures?.captures
  const capture = recordsCaptured?.[0]
  const query = capture?.request?.multiValueQueryString?.stateCode
  if (
    recordsCaptured?.length !== 1 ||
    capture?.name !== 'inquiry' ||
    capture.request?.method !== 'GET' ||
    capture.request?.url !== 'https://www.to.pima.gov/propertyInquiry' ||
    !Array.isArray(query) ||
    query.length !== 1 ||
    query[0] !== id
  )
    return reject('TAX_CAPTURE_MISMATCH')
  const selector = input.captures?.request_identifier
  if (selector && (typeof selector !== 'string' || selector.replace(/-/g, '').toUpperCase() !== id))
    return reject('PARCEL_ID_MISMATCH')
  const site = $('h6.card-title')
    .filter((_, el) => $(el).text().trim() === 'PROPERTY ADDRESS')
    .next('p')
  if (site.length !== 1) return reject('MISSING_OR_AMBIGUOUS_SITUS')
  const address = normalize(site.text())
  if (!address) return reject('MISSING_OR_AMBIGUOUS_SITUS')
  const bills = []
  const years = new Set()
  for (const panel of $('.yearlyCollapse').toArray()) {
    const fields = Object.create(null)
    for (const header of $(panel).find('.card-header').toArray()) {
      const key = $(header).text().trim()
      if (!['STATE CODE', 'TOTAL TAX', 'TAX YEAR'].includes(key)) continue
      if (Object.hasOwn(fields, key)) return reject('DUPLICATE_TAX_FIELD')
      fields[key] = $(header).next('.card-body').text().trim()
    }
    const year = fields['TAX YEAR']
    if (!/^\$?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(fields['TOTAL TAX']))
      return reject('INVALID_TOTAL_TAX')
    const amount = fields['TOTAL TAX'].replace(/[$,\s]/g, '')
    if (fields['STATE CODE'] !== id || !/^(19|20)\d{2}$/.test(year) || years.has(year)) {
      return reject('INCONSISTENT_TAX_STATEMENT')
    }
    if (!Number.isFinite(Number(amount))) return reject('INVALID_TOTAL_TAX')
    years.add(year)
    bills.push({ panel, year, amount })
  }
  if (!years.size) return reject('MISSING_TAX_BILLS')
  const legal =
    $('h6.card-title')
      .filter((_, el) => $(el).text().trim() === 'LEGAL DESCRIPTION')
      .first()
      .next('p')
      .text()
      .trim() || null
  const description = plat(legal?.replace(/\s*SQ\d{11}\s*$/, '').trim())
  const lot = description?.[2] ?? /\bLOT\s+(\d+[A-Z]?)\s*(?:SQ\d{11})?$/i.exec(legal)?.[1]
  if (!lot) return reject('MISSING_LEGAL_LOT')
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    subdivision: description?.[1] ?? null,
  })
  const sourceUrl = 'https://www.to.pima.gov/propertyInquiry/?stateCode=' + id
  await writeJson('normalized_address', address)
  await writeJson('location', {
    township: null,
    range: null,
    section: null,
    lot,
    block: description?.[3] ?? null,
  })
  await writeJson('file', {
    name: 'Pima County Treasurer real estate tax history',
    original_url: sourceUrl,
  })
  for (const key of ['address', 'location', 'file']) {
    await writeRelationship({
      type: 'property_has_' + key,
      name: 'rel_property_' + key,
      from: 'property',
      to: key === 'address' ? 'normalized_address' : key,
    })
  }
  const authority = $('title').text().trim()
  if (/^Pima County Treasurer['’]s Office$/i.test(authority)) {
    await writeJson('tax_authority', {
      authority_name: authority,
      authority_category: 'County',
      authority_account_identifier: null,
    })
    await writeRelationship({
      type: 'property_has_tax_authority',
      name: 'rel_property_authority',
      from: 'property',
      to: 'tax_authority',
    })
  }
  for (const { panel, year, amount } of bills) {
    const name = 'tax_' + year
    await writeJson(name, {
      tax_year: Number(year),
      yearly_tax_amount: Number(amount),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    // Only link the exact statement URL printed for this APN and year.
    const statement = '/taxStatement/?stateCode=' + id + '&taxYear=' + year
    if (
      $(panel)
        .find('a[href]')
        .toArray()
        .some((a) => $(a).attr('href') === statement)
    ) {
      const file = 'file_statement_' + year
      await writeJson(file, {
        name: 'Pima County Treasurer ' + year + ' Tax Statement',
        original_url: 'https://www.to.pima.gov' + statement,
      })
      await writeRelationship({ type: 'tax_has_file', name: 'rel_' + file, from: name, to: file })
    }
    await writeRelationship({
      type: 'tax_has_file',
      name: 'rel_file_' + name,
      from: name,
      to: 'file',
    })
    await writeRelationship({
      type: 'property_has_tax',
      name: 'rel_property_' + name,
      from: 'property',
      to: name,
    })
  }
}
