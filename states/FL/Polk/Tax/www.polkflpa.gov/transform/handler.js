import * as cheerio from 'cheerio'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('report'))
  const text = node => node.text().replace(/\s+/g, ' ').trim()
  const request = input.captures.captures.find(c => c.name === 'report').request
  const id = request.multiValueQueryString.ParcelID[0]
  const label = /Parcel Details:\s*([\d-]+)/i.exec(text($('h1')))
  if (!/^\d{18}$/.test(id) || label?.[1].replace(/-/g, '') !== id) throw Error('Parcel mismatch')
  const legal = $('#legalLines').clone()
  legal.children('h3, div').remove()
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(legal) || null,
  }
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.report)
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request')
  await writeJson('file', {
    name: 'Polk County Property Appraiser parcel report',
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  await link('file_has_source_http_request', 'file', 'source_http_request')
  const field = heading => {
    for (const h of $('#genData h4').toArray()) {
      if (text($(h)).startsWith(heading)) return text($(h).next('table').find('td').first())
    }
    return ''
  }
  await writeJson('address', address(field('Physical Street Address'), field('Postal City and Zip')))
  // The appraiser's first six digits are range, township and section, in that order.
  await writeJson('location', {
    range: id.slice(0, 2), township: id.slice(2, 4), section: id.slice(4, 6),
    block: /\bBLK\s+([A-Z0-9]+)\b/i.exec(text(legal))?.[1] || null,
  })
  await link('property_has_address', 'property', 'address')
  await link('property_has_location', 'property', 'location')
  const year = /Value Summary\s*\((\d{4})\)/i.exec(text($('#valueSummary h3')))?.[1]
  if (!year) throw Error('Missing assessment year')
  const rows = selector => $(selector + ' tr').toArray().map(row =>
    $(row).children('td').toArray().map(td => text($(td))))
  const values = rows('#valueSummary')
  const taxes = rows('#parcelTaxes')
  function amount(table, label, index) {
    const raw = table.find(row => row[0]?.toUpperCase() === label)?.[index]
    if (/^\$?[\d,]+(?:\.\d+)?$/.test(raw)) return Number(raw.replace(/[$,]/g, ''))
    return undefined
  }
  const tax = {
    tax_year: +year,
    property_assessed_value_amount: amount(values, 'ASSESSED VALUE', 1),
    property_market_value_amount: amount(values, 'JUST MARKET VALUE', 1),
    property_land_amount: amount(values, 'LAND VALUE', 1),
    property_building_amount: amount(values, 'BUILDING VALUE', 1) ?? null,
    property_exemption_amount: amount(values, 'EXEMPTION VALUE (COUNTY)', 1),
    county_taxable_value_amount: amount(values, 'TAXABLE VALUE (COUNTY)', 1),
    monthly_tax_amount: null, period_start_date: null, period_end_date: null,
  }
  if (tax.property_assessed_value_amount == null) throw Error('No assessment found')
  const final = taxes[0]?.findIndex(label => label === year + ' Final')
  if (final > 0) {
    tax.yearly_tax_amount = amount(taxes, 'TOTAL TAXES', final)
    tax.millage_rate = amount(taxes, 'MILLAGE RATE', final)
  }
  await writeJson('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_file', 'tax', 'file')
  await link('tax_has_source_http_request', 'tax', 'source_http_request')
}
function address(line, cityZip) {
  const city = /^(.+?)[ ,]+FL[ ,]+(\d{5})(?:-(\d{4}))?$/.exec(cityZip.toUpperCase())
  const parts = line.trim().toUpperCase().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffixes = ['St', 'Ave', 'Blvd', 'Cir', 'Ct', 'Dr', 'Hwy', 'Ln', 'Pkwy', 'Pl', 'Rd', 'Ter', 'Trl', 'Way']
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city?.[1] || null, postal_code: city?.[2] || null, plus_four_postal_code: city?.[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: parts.some(p => direction.test(p)) ? null : parts.join(' ') || null,
    street_suffix_type: suffix || null, unit_identifier: null, route_number: null,
  }
}
