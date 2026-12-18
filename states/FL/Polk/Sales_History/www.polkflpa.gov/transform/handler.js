import * as cheerio from 'cheerio'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('report'))
  const text = node => node.text().replace(/\s+/g, ' ').trim()
  const request = input.captures.captures.find(c => c.name === 'report').request
  // Screen, print and mobile headings can repeat the same parcel.
  const ids = $('h1').toArray().map(h => /Parcel Details:\s*([\d-]+)/i.exec($(h).text())?.[1].replace(/-/g, ''))
  if (new Set(ids).size !== 1 || !/^\d{18}$/.test(ids[0]) || /^0+$/.test(ids[0]))
    throw Error('Missing or conflicting parcel headings')
  const id = ids[0]
  const query = request.multiValueQueryString.ParcelID
  if (query.length !== 1 || id !== query[0]) throw Error('Parcel mismatch')
  const field = heading => {
    const headings = $('#genData h4').toArray().filter(h => text($(h)).startsWith(heading))
    if (headings.length !== 1) throw Error('Missing or ambiguous ' + heading)
    return $(headings[0]).next('table').find('td').toArray().map(td => text($(td))).filter(Boolean)
  }
  const street = field('Physical Street Address')
  const city = field('Postal City and Zip')
  if (!street.length || street.length > 2 || city.length !== 1) throw Error('Ambiguous physical address')
  const physical = address(street.join(' '), city[0])
  const legal = $('#legalLines').clone()
  legal.children('h3, div').remove()
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(legal) || null,
  }
  // The month of a sale and the recording day of a deed are distinct.
  const transfers = []
  for (const row of $('#saleHist tr').toArray()) {
    const cells = $(row).children('td').toArray().map(td => text($(td)))
    if (cells.length !== 6 || !/^\$(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(cells[5])) continue
    const date = /^(\d{2})\/(?:(\d{2})\/)?(\d{4})$/.exec(cells[1])
    if (!date || +date[1] < 1 || +date[1] > 12 || +date[3] < 1800) throw Error('Invalid sale month')
    const day = date[2] ? [date[3], date[1], date[2]].join('-') : null
    if (day && new Date(day).toISOString().slice(0,10) !== day) throw Error('Invalid sale date')
    transfers.push({ ownership_transfer_date: day, purchase_price_amount: Number(cells[5].replace(/[$,]/g,'')) })
  }
  if (!transfers.length) throw Error('No priced transfers in this report')
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.report)
  const description = property.property_legal_description_text
  property.subdivision = /^(.+?)\s+PB\s+\d+\b/i.exec(description)?.[1]
  const use = /Use Code.*?\(Code:\s*(\d{2})\d{2}\)/.exec(text($('#genData')))?.[1]
  if (+use >= 1 && +use <= 9) property.property_usage_type = 'Residential'
  const buildings = text($('#bldngs'))
  const years = [...buildings.matchAll(/Actual Year Built:\s*(\d{4})/gi)]
  if (years.length === 1 && +years[0][1] >= 1800) property.property_structure_built_year = +years[0][1]
  if (years.some(m => +m[1] >= 1800)) property.build_status = 'Improved'
  const units = /\bUNITS\s*(\d+)\s+UNIT/i.exec(buildings)
  if (years.length === 1 && +units?.[1] > 0) property.number_of_units = +units[1]
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request')
  await writeJson('file', {
    name: 'Polk County Property Appraiser parcel report',
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  await link('file_has_source_http_request', 'file', 'source_http_request')
  await writeJson('address', physical)
  // The appraiser's first six digits are range, township and section, in that order.
  await writeJson('location', {
    range: id.slice(0, 2), township: id.slice(2, 4), section: id.slice(4, 6),
    lot: /\bLOTS?\s+([A-Z0-9-]+(?:\s*&\s*[A-Z0-9-]+)?)/i.exec(description)?.[1] || null,
    block: /\bBLK\s+([A-Z0-9]+)\b/i.exec(text(legal))?.[1] || null,
  })
  await link('property_has_address', 'property', 'address')
  await link('property_has_location', 'property', 'location')
  for (const [index, transfer] of transfers.entries()) {
    const sale = 'sales_history_' + (index + 1)
    await writeJson(sale, transfer)
    await link('sales_history_has_source_http_request', sale, 'source_http_request')
    if (index === 0) {
      await link('property_has_sales_history', 'property', sale)
      await link('sales_history_has_file', sale, 'file')
    }
  }

}
// Each handler is shipped alone. Preserve street directionals and explicit unit identifiers.
function address(line, cityZip) {
  const city = /^([A-Z][A-Z .'-]*?)[ ,]+(?:FL|FLORIDA)[ ,]+(\d{5})(?:-(\d{4}))?$/.exec(cityZip.trim().toUpperCase())
  let street = line.toUpperCase().trim().replace(/\s+/g, ' ').replace(/\.(?= |$)/g, '')
  const unit = /[ ,]+(?:(?:APT|APARTMENT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)(?:\s+#?\s*|#|(?=\d))|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(street)
  if (unit) street = street.slice(0, unit.index)
  if (!city || !/^3[2-4]\d{3}$/.test(city[2]) || !/^\d+[A-Z]?(?:-\d+)? [A-Z\d '&-]+$/.test(street) ||
      /\b(?:UNKNOWN|NONE|UNASSIGNED|UNAVAILABLE|TBD|VACANT|UNNAMED|ADDRESS|APT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)\b/.test(street) ||
      /^(?:NULL|NONE|UNKNOWN|TBD|UNAVAILABLE)$/.test(city[1])) throw Error('Missing or ambiguous Polk property address')
  const parts = street.split(' ')
  const number = parts.shift()
  const directions = {N:'N',S:'S',E:'E',W:'W',NE:'NE',NW:'NW',SE:'SE',SW:'SW',NORTH:'N',SOUTH:'S',EAST:'E',WEST:'W'}
  const suffixes = {
    STREET:'St', AVENUE:'Ave', BOULEVARD:'Blvd', CIRCLE:'Cir', COURT:'Ct', DRIVE:'Dr', HIGHWAY:'Hwy',
    LANE:'Ln', PARKWAY:'Pkwy', PLACE:'Pl', ROAD:'Rd', TERRACE:'Ter', TRAIL:'Trl', WAY:'Way', LOOP:'Loop',
    CROSSING:'Xing', POINT:'Pt', RIDGE:'Rdg', SQUARE:'Sq', COVE:'Cv', PASS:'Pass', RUN:'Run', PATH:'Path',
    WALK:'Walk', BEND:'Bnd', TRACE:'Trce', EXPRESSWAY:'Expy', PLAZA:'Plz', GARDENS:'Gdns', GROVE:'Grv'
  }
  for (const code of Object.values(suffixes)) suffixes[code.toUpperCase()] = code
  const post = parts.length > 2 && directions[parts.at(-1)] ? directions[parts.pop()] : null
  const suffix = parts.length > 1 && suffixes[parts.at(-1)] ? suffixes[parts.pop()] : null
  const pre = parts.length > 1 && directions[parts[0]] ? directions[parts.shift()] : null
  const name = parts.join(' ')
  if (!parseInt(number,10) || !/[A-Z]/.test(name) || /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
      /\b(?:RD|ST|LN|DR|AVE|CT|BLVD|ROAD|DRIVE|STREET) \d+[A-Z]?$/.test(name) && !/^(?:STATE|COUNTY|US) /.test(name))
    throw Error('Incomplete or ambiguous street or unit')
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix, unit_identifier: unit?.[1] || null, route_number: null,
  }
}
