import { load } from 'cheerio'

function normalize(row) {
  const text = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const suffix = text(row.AD_SUFFIX)
  const suffixes = {
    RD: 'Rd',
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
  const dir = (value) => (/^(N|S|E|W|NE|NW|SE|SW)$/.test(text(value)) ? text(value) : null)
  const city = text(row.ZIPCITY)
  const street = text(row.AD_STREET)
  if (!street || /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(street)) throw Error('Ambiguous street name')
  return {
    street_number: text(row.STREET_NO),
    street_name: street,
    street_pre_directional_text: dir(row.STREET_DIR),
    street_post_directional_text: dir(row.SUFFIX_DIR),
    street_suffix_type: suffixes[suffix] ?? null,
    unit_identifier: null,
    route_number: null,
    city_name: city && /^[A-Z '\-]+$/.test(city) ? city : null,
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    postal_code: /^[1-9]\d{4}$/.test(row.ZIPCODE) ? String(row.ZIPCODE) : null,
    plus_four_postal_code: null,
  }
}

async function primaryAddress(readCapture, id) {
  const rows = JSON.parse(await readCapture('addresses')).features.map((f) => f.attributes)
  const primary = rows.length === 1 ? rows : rows.filter((row) => row.ADR_PRIM === 'Y')
  if (primary.length !== 1 || primary[0].PARCEL !== id) throw Error('No unique primary address')
  return primary[0]
}

export async function handler({ readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('inquiry'))
  const id = $('h4 b').first().text().trim()
  if (!/^\d{8}[A-Z0-9]$/.test(id)) throw Error('Invalid Pima tax parcel')
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  const address = await primaryAddress(readCapture, id)
  const sourceUrl = 'https://www.to.pima.gov/propertyInquiry/?stateCode=' + id
  await writeJson('normalized_address', normalize(address))
  await writeJson('location', {
    latitude: address.LAT,
    longitude: address.LON,
    township: null,
    range: null,
    section: null,
    block: null,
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
  const years = new Set()
  for (const panel of $('.yearlyCollapse').toArray()) {
    const fields = {}
    $(panel)
      .find('.card-header')
      .each((_, header) => {
        const key = $(header).text().trim()
        fields[key] = $(header).next('.card-body').text().trim()
      })
    const year = fields['TAX YEAR']
    const amount = fields['TOTAL TAX']?.replace(/[$,\s]/g, '')
    if (fields['STATE CODE'] !== id || !/^\d{4}$/.test(year) || years.has(year)) {
      throw Error('Inconsistent tax statement')
    }
    if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) throw Error('Invalid total tax')
    years.add(year)
    const name = 'tax_' + year
    await writeJson(name, {
      tax_year: Number(year),
      yearly_tax_amount: Number(amount),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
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
  if (!years.size) throw Error('No annual tax bills')
}
