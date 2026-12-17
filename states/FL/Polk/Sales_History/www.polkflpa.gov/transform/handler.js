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
  const description = property.property_legal_description_text
  property.subdivision = /^(.+?)\s+PB\s+\d+\b/i.exec(description)?.[1]
  const use = /Use Code.*?\(Code:\s*(\d{2})\d{2}\)/.exec(text($('#genData')))?.[1]
  if (+use >= 1 && +use <= 9) property.property_usage_type = 'Residential'
  const buildings = text($('#bldngs'))
  const years = [...buildings.matchAll(/Actual Year Built:\s*(\d{4})/gi)]
  if (years.length === 1 && +years[0][1] > 0) property.property_structure_built_year = +years[0][1]
  if (years.length) property.build_status = 'Improved'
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
    lot: /\bLOTS?\s+([A-Z0-9-]+(?:\s*&\s*[A-Z0-9-]+)?)/i.exec(description)?.[1] || null,
    block: /\bBLK\s+([A-Z0-9]+)\b/i.exec(text(legal))?.[1] || null,
  })
  await link('property_has_address', 'property', 'address')
  await link('property_has_location', 'property', 'location')
  let count = 0
  for (const row of $('#saleHist tr').toArray()) {
    const cells = $(row).children('td').toArray().map(td => text($(td)))
    if (cells.length !== 6 || !/^\$[\d,]+(?:\.\d+)?$/.test(cells[5])) continue
    const date = /^(\d{2})\/(?:(\d{2})\/)?(\d{4})$/.exec(cells[1])
    if (!date) continue
    // Only month/year appears on most reports. The lexicon requires a complete date or null.
    let transfer = date[2] ? [date[3], date[1], date[2]].join('-') : null
    const deed = input.captures.captures.find(c => c.name === 'deed')
    if (deed && count === 0) {
      const rows = JSON.parse(await readCapture('deed'))
      const ref = /^(\d+)\s*\/\s*(\d+)$/.exec(cells[0])
      const recorded = String(rows[0]?.rec_date).slice(0, 10)
      if (!rows.length || !ref || rows.some(r => +r.book !== +ref[1] || +r.page !== +ref[2] ||
          r.doc_id !== rows[0].doc_id || r.doc_type !== 'DEED') ||
          !/^\d{4}-\d\d-\d\d$/.test(recorded) || recorded.slice(0, 7) !== date[3] + '-' + date[1]) {
        throw Error('Deed reference or recorded month disagrees with parcel sale')
      }
      transfer ??= recorded
      await writeJson('source_http_request_deed', deed.request)
      await link('source_http_request_has_source_document', 'source_http_request_deed', input.capture_documents.deed)
    }
    const sale = 'sales_history_' + ++count
    await writeJson(sale, {
      ownership_transfer_date: transfer,
      purchase_price_amount: Number(cells[5].replace(/[$,]/g, '')),
    })
    if (count === 1) await link('property_has_sales_history', 'property', sale)
    await link('sales_history_has_source_http_request', sale, 'source_http_request')
    if (deed && count === 1) await link('sales_history_has_source_http_request', sale, 'source_http_request_deed')
    if (count === 1) await link('sales_history_has_file', sale, 'file')
  }
  if (!count) throw Error('No priced transfers in this report')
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
