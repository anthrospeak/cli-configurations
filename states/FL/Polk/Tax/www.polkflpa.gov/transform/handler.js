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
  const year = /Value Summary\s*\((\d{4})\)/i.exec(text($('#valueSummary h3')))?.[1]
  if (!year || +year < 1800 || $("#valueSummary h3").length !== 1) throw Error('Missing assessment year')
  const rows = selector => $(selector + ' tr').toArray().map(row =>
    $(row).children('td').toArray().map(td => text($(td))))
  const values = rows('#valueSummary')
  const taxes = rows('#parcelTaxes')
  function amount(table, label, index) {
    const raw = table.find(row => row[0]?.toUpperCase() === label)?.[index]
    if (/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(raw)) return Number(raw.replace(/[$,]/g, ''))
    return undefined
  }
  const district = rows('#valueDistrict')
  const column = district[0]?.findIndex(v => /^Taxable Value$/i.test(v))
  const districtValue = pattern => {
    if (!(column > 0)) return undefined
    const amounts = district.filter(r => pattern.test(r[0])).map(r => amount([r], r[0].toUpperCase(), column))
    if (new Set(amounts).size === 1) return amounts[0]
  }
  const tax = {
    school_taxable_value_amount: districtValue(/SCHOOL BOARD/i),
    city_taxable_value_amount: districtValue(/^CITY OF /i),
    agricultural_valuation_amount: amount(values, 'AG CLASSIFIED LAND VALUE', 1),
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
  const prior = rows('#priorValues')
  const assessments = [tax]
  for (const [i, label] of (prior[0] || []).entries()) {
    if (!/^\d{4}$/.test(label) || +label >= +year) continue
    const assessed = amount(prior, 'ASSESSED VALUE', i)
    if (assessed == null) continue
    const history = {
      tax_year: +label,
      property_assessed_value_amount: assessed,
      property_market_value_amount: amount(prior, 'JUST MARKET VALUE', i),
      property_land_amount: amount(prior, 'LAND VALUE', i),
      property_building_amount: amount(prior, 'BUILDING VALUE', i) ?? null,
      property_exemption_amount: amount(prior, 'EXEMPTION VALUE (COUNTY)', i),
      county_taxable_value_amount: amount(prior, 'TAXABLE VALUE (COUNTY)', i),
      monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    }
    const col = taxes[0]?.findIndex(v => v === label + ' Final' || v === 'Last Year (' + label + ')')
    if (col > 0) {
      history.yearly_tax_amount = amount(taxes, 'TOTAL TAXES', col)
      history.millage_rate = amount(taxes, 'MILLAGE RATE', col)
    }
    assessments.push(history)
  }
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
  for (const assessment of assessments) {
    const name = assessment === tax ? 'tax' : 'tax_' + assessment.tax_year
    await writeJson(name, assessment)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
    await link('tax_has_source_http_request', name, 'source_http_request')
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
