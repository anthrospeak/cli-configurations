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
  const legal =
    ['Legal_Desc', 'Legal_De_1', 'Legal_De_2', 'Legal_De_3']
      .map(field)
      .filter((x) => x && x !== 'NA')
      .join(' ') || null
  const year = Number(field('Bldg1_YrBu'))
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (year >= 1000 && year <= 9999) {
    property.property_structure_built_year = year
    property.build_status = 'Improved'
  }
  if (Number(field('Bldg1_Beds')) > 0) property.property_usage_type = 'Residential'
  const sub = legal?.match(/#SU:?\s*([^#]+)(?:#|$)/)?.[1].trim()
  if (sub) property.subdivision = sub
  const zoning = [field('Zoning_Pri'), field('Zoning_Sec')].filter(Boolean).join(', ')
  if (zoning) property.zoning = zoning
  await emit('property', 'property', property, parcelSource)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    lot: legal?.match(/^LOT\s+([\w-]+)/i)?.[1] ?? null,
    block: legal?.match(/\bBLOCK\s+([\w-]+)/i)?.[1] ?? null,
    township: null,
    section: null,
    range: null,
  }
  await emit('location', 'location', location, parcelSource)
  await link('property_has_location', 'property', 'location')
  const bills = input.captures.captures.filter((c) => c.name.startsWith('bill-'))
  if (!bills.length) throw Error('Missing real estate receipts')
  const amount = (text) => {
    const value = text.trim().replace(/,/g, '')
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw Error('Missing or invalid tax detail')
    return Number(value)
  }
  const authority = 'tax_authority'
  await writeJson(authority, {
    authority_name: 'Richland County',
    authority_account_identifier: null,
    authority_category: 'County',
  })
  await link('property_has_tax_authority', 'property', authority)
  const seen = new Set()
  let firstExemption = true
  for (const [i, capture] of bills.entries()) {
    const doc = load(await readCapture(capture.name))
    const label = (name) => {
      const el = doc('strong').filter((_, e) => doc(e).text().trim() === name)
      if (el.length !== 1) throw Error('Missing receipt ' + name)
      return el.parent().next().text().trim()
    }
    const notice = label('Notice #'),
      year = label('Tax Year')
    const r = capture.request
    if (
      !/^R-\d{4}-\d+$/.test(notice) ||
      notice.slice(2, 6) !== year ||
      capture.name !== 'bill-' + notice.toLowerCase() ||
      seen.has(notice) ||
      label('Tax Map #') !== id.slice(1) ||
      street(label('Location')) !== site ||
      r.url !== 'https://www7.richlandcountysc.gov/TreasurerTaxInfoPayment/Main' ||
      r.multiValueQueryString.handler.join() !== 'GetRealEstate' ||
      r.method !== 'POST' ||
      r.body !== 'noticeNumber=' + notice + '&viewType=_PrintRealEstateReceipt&year=' + year
    )
      throw Error('Tax receipt does not match parcel, situs or request')
    seen.add(notice)
    const table = doc('table').filter((_, e) => doc(e).text().includes('Total Assessment'))
    const cells = table.find('tbody td')
    if (cells.length !== 3 || !table.text().includes('Millage'))
      throw Error('Unexpected assessment table')
    const tax = {
      tax_year: Number(year),
      property_assessed_value_amount: amount(cells.eq(1).text()),
      millage_rate: amount(cells.eq(2).text()),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const cents = (name) => {
      const el = doc('div.col-6').filter((_, e) => doc(e).text().trim() === name)
      if (el.length !== 1) throw Error('Unexpected receipt charge: ' + name)
      return Math.round(100 * amount(el.next().text()))
    }
    // Check against the printed total before removing non-tax charges.
    // City Sales-Cr is displayed separately but already reflected in the
    // combined credit. Do not deduct it again or use the unpaid balance.
    const homestead = cents('Homestead')
    const net =
      cents('County Tax') +
      cents('City Tax') +
      cents('County Sales-Cr') +
      homestead +
      cents('County Relief')
    const billed =
      cents('Current Payment') - cents('Solid Waste') - cents('City Pen') - cents('Pen/Cost')
    if (billed >= 0 && Math.abs(net - billed) <= 2) tax.yearly_tax_amount = billed / 100
    const src = await source(capture.name)
    const key = 'tax_' + (i + 1),
      file = 'file_' + (i + 1)
    await emit('tax', key, tax, src)
    await link('property_has_tax', 'property', key)
    await emit(
      'file',
      file,
      {
        name: 'Richland County real estate tax receipt ' + notice,
        original_url: r.url + '?handler=GetRealEstate',
      },
      src,
    )
    await link('property_has_file', 'property', file)
    await link('tax_has_file', key, file)
    await link('tax_authority_has_source_http_request', authority, src)
    // These two relationships are singletons in the Tax lexicon.
    if (i === 0) await link('tax_has_authority', key, authority)
    if (homestead < 0) {
      const exemption = 'tax_exemption_' + (i + 1)
      await emit(
        'tax_exemption',
        exemption,
        { exemption_type: 'Homestead', exemption_value: -homestead / 100, tax_year: Number(year) },
        src,
      )
      if (firstExemption) await link('tax_has_exemptions', key, exemption)
      firstExemption = false
    }
  }
}
