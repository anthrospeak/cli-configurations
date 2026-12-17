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
  const buildings = text($('#bldngs'))
  const years = [...buildings.matchAll(/Actual Year Built:\s*(\d{4})/g)]
  if (years.length === 1 && +years[0][1] > 0) property.property_structure_built_year = +years[0][1]
  const useCode = /Use Code.*?\(Code:\s*(\d{2})\d{2}\)/.exec(text($('#genData')))?.[1]
  if (useCode && Number(useCode) >= 1 && Number(useCode) <= 9) property.property_usage_type = 'Residential'
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request')
  await writeJson('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request')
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
