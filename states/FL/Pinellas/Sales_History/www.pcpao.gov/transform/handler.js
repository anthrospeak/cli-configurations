import { load } from 'cheerio'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const html = await readCapture('property-detail')
  const request = input.captures.captures.find(c => c.name === 'property-detail')?.request
  const strap = html.match(/\bvar\s+g_strap\s*=\s*["']([A-Z0-9]{18})["']/i)?.[1]
  if (!strap || strap !== request?.multiValueQueryString?.s?.[0]) {
    throw Error('Pinellas STRAP does not match request')
  }
  const parcel_identifier = strap.replace(/^(.{2})(.{2})(.{2})(.{5})(.{3})(.{4})$/, '$1 $2 $3 $4 $5 $6')
  const $ = load(html)
  const use = $('#property_use').text().trim()
  const units = $('#tlu').text().trim().replace(/,/g, '')
  const years = [...new Set($('#Yrb').text().split('|').map(value => value.trim()))]
  const built = Number($('#tbs').text().trim().replace(/,/g, '')) > 0
  const condo = /^04\d{2}\b/.test(use) && /condominium/i.test(use)
  const property = {
    parcel_identifier,
    property_type: condo ? 'Unit' : built ? 'Building' : 'LandParcel',
    property_legal_description_text: $('#legal_full_desc').attr('value')?.trim() || $('#legal_desc').attr('value')?.trim() || null
  }
  if (condo) property.ownership_estate_type = 'Condominium'
  if (/^0[1-8]\d{2}\b/.test(use)) property.property_usage_type = 'Residential'
  if (built) property.build_status = 'Improved'
  if (/^[1-9]\d*$/.test(units)) property.number_of_units = Number(units)
  if (years.length === 1 && /^(18|19|20)\d{2}$/.test(years[0])) property.property_structure_built_year = Number(years[0])
  if (/^0310\b/.test(use) && Number(units) > 10) property.structure_form = 'MultiFamilyMoreThan10'
  if (/^1000\s+Vacant Commercial Land/i.test(use)) {
    property.property_usage_type = 'Commercial'
    if ($('#tbs').text().trim() === '0') property.build_status = 'VacantLand'
  }
  const subdivision = property.property_legal_description_text?.match(/^(.+) BLK \w+, LOT \w+\b/i)
  if (subdivision) property.subdivision = subdivision[1]

  await writeJson('source_http_request', request)
  async function writeEntity(type, name, entity) {
    await writeJson(name, entity)
    await writeRelationship({
      type: type + '_has_source_http_request', name: name + '_source',
      from: name, to: 'source_http_request'
    })
    if (type !== 'property') {
      await writeRelationship({
        type: 'property_has_' + type, name: 'property_has_' + name,
        from: 'property', to: name
      })
    }
  }
  await writeEntity('property', 'property', property)

  // Situs is separate from the owner's mailing address. Keep the line break before the city.
  const lines = $('#site_address').html()?.split(/<br\s*\/?>/i) ?? []
  const city = lines[1]?.trim().toUpperCase().match(/^(.+?),\s*FL\s+(\d{5})(?:-(\d{4}))?$/)
  const [street, unit] = (lines[0] ?? '').trim().toUpperCase().split(/\s*#\s*/)
  if (!city || !street || /[<>]/.test(street)) throw Error('Missing or unrecognized Pinellas situs address')
  const parts = street.trim().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const suffixes = ['Ave','Blvd','Cir','Ct','Dr','Hwy','Ln','Pkwy','Pl','Rd','St','Ter','Trl','Way']
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  await writeJson('normalized_address', {
    city_name: city[1], county_name: 'Pinellas', country_code: 'US', state_code: 'FL',
    postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_name: parts.join(' '), street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null
  })
  await writeRelationship({
    type: 'normalized_address_has_source_http_request', name: 'address_source',
    from: 'normalized_address', to: 'source_http_request'
  })
  await writeRelationship({
    type: 'property_has_address', name: 'property_address', from: 'property', to: 'normalized_address'
  })
  const [range, township, section, , block, lot] = parcel_identifier.split(' ')
  await writeEntity('location', 'location', {
    township: township + 'S', range: range + 'E', section,
    block: block === '000' ? null : block, lot: lot === '0000' ? null : lot
  })
  await writeEntity('file', 'file', {
    name: 'Pinellas County Property Appraiser property details',
    original_url: request.url + '?s=' + strap
  })

  function rows(selector) {
    const result = []
    $(selector + ' tbody tr').each((_, row) => {
      const cells = []
      $(row).find('td').each((_, td) => cells.push($(td).text().trim()))
      result.push(cells)
    })
    return result
  }

  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  const sales = []
  const seen = new Set()
  for (const row of rows('#tblSalesHistory')) {
    const [date, amount] = row
    const key = JSON.stringify(row)
    if (seen.has(key)) continue
    seen.add(key)
    const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(date)
    const price = amount?.replace(/[$,]/g, '')
    if (!match) continue
    const month = months.indexOf(match[2]) + 1
    if (!month) throw Error('Unexpected sale month')
    sales.push({
      ownership_transfer_date: [match[3], String(month).padStart(2, '0'), match[1].padStart(2, '0')].join('-'),
      ...(/^\d+(\.\d+)?$/.test(price) ? { purchase_price_amount: Number(price) } : {})
    })
  }
  if (!sales.some(sale => sale.purchase_price_amount != null)) throw Error('No dated sales with a reported price')
  // The standalone Sales History schema has a single property_has_sales_history link.
  sales.sort((a, b) => a.ownership_transfer_date < b.ownership_transfer_date ? 1 :
    a.ownership_transfer_date > b.ownership_transfer_date ? -1 : 0)
  const primary = sales.find(sale => sale.purchase_price_amount != null)
  await writeEntity('sales_history', 'sales_history', primary)
  for (const [index, sale] of sales.entries()) {
    if (sale === primary) continue
    const name = 'sales_history_' + (index + 1)
    await writeJson(name, sale)
    await writeRelationship({ type: 'sales_history_has_source_http_request', name: name + '_source', from: name, to: 'source_http_request' })
  }
  await writeRelationship({ type: 'sales_history_has_file', name: 'sale_file', from: 'sales_history', to: 'file' })
}
