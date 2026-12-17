import { load } from 'cheerio'

// Restrict the split to a full platted description with a single lot.
function plat(legal) {
  return /^([A-Z][A-Z0-9 .&'-]+?)\s+LOT\s+(\d+[A-Z]?)(?:\s+(?:BLK|BLOCK)\s+([A-Z0-9]+))?$/i.exec(
    legal?.trim(),
  )
}

function normalize(row) {
  const text = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const suffix = text(row.AD_SUFFIX)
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
  function dir(value) {
    const token = text(value)
    if (token && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(token)) throw Error('Unknown street direction')
    return token
  }
  if (suffix && !Object.hasOwn(suffixes, suffix)) throw Error('Unrecognized street type: ' + suffix)
  if (!/^[1-9]\d*[A-Z]?$/.test(text(row.STREET_NO))) throw Error('Missing street number')
  const city = text(row.ZIPCITY)
  const street = text(row.AD_STREET)
  if (
    !street ||
    !/[A-Z0-9]/.test(street) ||
    /^(UNKNOWN|NOT ASSIGNED|NONE|TBD|N\/A|UNASSIGNED|UNNAMED|VACANT)$/.test(street) ||
    /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(street)
  )
    throw Error('Ambiguous street name')
  return {
    street_number: text(row.STREET_NO),
    street_name: street,
    street_pre_directional_text: dir(row.STREET_DIR),
    street_post_directional_text: dir(row.SUFFIX_DIR),
    street_suffix_type: suffixes[suffix] ?? null,
    unit_identifier: row.unit ?? null,
    route_number: null,
    city_name: city && /^[A-Z '\-]+$/.test(city) ? city : null,
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    postal_code: /^[1-9]\d{4}$/.test(row.ZIPCODE) ? String(row.ZIPCODE) : null,
    plus_four_postal_code: null,
  }
}

function features(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw Error('Missing or incomplete Pima features')
  return data.features
}

function checkStreet(row, raw, separateUnit) {
  const clean = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase()
      .replace(/\./g, '')
      .replace(/\s+/g, ' ')
  const components = [row.STREET_NO, row.STREET_DIR, row.AD_STREET, row.AD_SUFFIX, row.SUFFIX_DIR]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const line = clean(raw)
  const suffix = line.slice(components.length)
  const unit = /^(?:,?\s+)(?:UNIT\s*|APT\s*|STE\s*|SUITE\s*|#\s*)([A-Z0-9-]+)$/.exec(suffix)?.[1]
  const explicit = clean(separateUnit).replace(/^(?:UNIT |APT |STE |SUITE |#\s*)/, '')
  if (
    !line.startsWith(components) ||
    (suffix && !unit) ||
    (explicit && !/^[A-Z0-9-]+$/.test(explicit)) ||
    (explicit && unit && explicit !== unit) ||
    (row.unit && (unit || explicit) !== row.unit)
  )
    throw Error('Street or unit conflicts with Pima address')
  row.unit = unit || explicit || null
}

async function primaryAddress(readCapture, id) {
  const rows = features(JSON.parse(await readCapture('addresses'))).map((f) => f.attributes)
  if (typeof id !== 'string' || !/^\d{8}[A-Z0-9]$/.test(id) || rows.some((r) => r.PARCEL !== id))
    throw Error('Address parcel mismatch')
  const primary = rows.length === 1 ? rows : rows.filter((row) => row.ADR_PRIM === 'Y')
  if (primary.length !== 1) throw Error('No unique primary address')
  const row = primary[0]
  checkStreet(row, row.ADDRESS)
  normalize(row)
  return row
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('inquiry'))
  const id = $('h4 b').first().text().trim()
  if (!/^\d{8}[A-Z0-9]$/.test(id)) throw Error('Invalid Pima tax parcel')
  const selector = input.captures?.request_identifier
  if (selector && selector.replace(/-/g, '').toUpperCase() !== id)
    throw Error('Captured parcel differs from the request')
  const address = await primaryAddress(readCapture, id)
  const site = $('h6.card-title')
    .filter((_, el) => $(el).text().trim() === 'PROPERTY ADDRESS')
    .next('p')
  if (site.length !== 1) throw Error('Missing Treasurer situs')
  checkStreet(address, site.text())
  const bills = []
  const years = new Set()
  for (const panel of $('.yearlyCollapse').toArray()) {
    const fields = {}
    $(panel)
      .find('.card-header')
      .each((_, header) => {
        const key = $(header).text().trim()
        if (['STATE CODE', 'TOTAL TAX', 'TAX YEAR'].includes(key) && Object.hasOwn(fields, key))
          throw Error('Duplicate tax field')
        fields[key] = $(header).next('.card-body').text().trim()
      })
    const year = fields['TAX YEAR']
    if (!/^\$?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(fields['TOTAL TAX']))
      throw Error('Malformed total tax')
    const amount = fields['TOTAL TAX'].replace(/[$,\s]/g, '')
    if (fields['STATE CODE'] !== id || !/^(19|20)\d{2}$/.test(year) || years.has(year)) {
      throw Error('Inconsistent tax statement')
    }
    if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) throw Error('Invalid total tax')
    years.add(year)
    bills.push({ panel, year, amount })
  }
  if (!years.size) throw Error('No annual tax bills')
  const legal =
    $('h6.card-title')
      .filter((_, el) => $(el).text().trim() === 'LEGAL DESCRIPTION')
      .first()
      .next('p')
      .text()
      .trim() || null
  const description = plat(legal)
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    subdivision: description?.[1] ?? null,
  })
  const sourceUrl = 'https://www.to.pima.gov/propertyInquiry/?stateCode=' + id
  await writeJson('normalized_address', normalize(address))
  await writeJson('location', {
    latitude: address.LAT,
    longitude: address.LON,
    township: null,
    range: null,
    section: null,
    lot: description?.[2] ?? null,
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
