export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = input.captures.captures.find(c => c.name === 'parcel').request
  const features = JSON.parse(await readCapture('parcel')).features
  const row = features[0].attributes
  const id = row.PARCELID
  if (features.length !== 1 || !/^\d{18}$/.test(id) || request.multiValueQueryString.where[0] !== "PARCELID = '" + id + "'") {
    throw Error('Parcel mismatch')
  }
  const site = /^(.+?)\s{2,}(.+?)\s+(\d{5})$/.exec(row.PROP_LOCATION?.trim())
  if (!site) throw Error('Expected separate street, city and ZIP on the parcel')
  const legal = row.SHORT_DESC?.replace(/\s+/g, ' ').trim() || null
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  await writeJson('property', {
    property_type: 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: legal,
  })
  await link('property_has_source_http_request', 'property', 'source_http_request')
  await writeJson('address', address(site[1], site[2] + ' FL ' + site[3]))
  await writeJson('location', {
    range: id.slice(0, 2), township: id.slice(2, 4), section: id.slice(4, 6),
    block: /\bBLK\s+([A-Z0-9]+)\b/i.exec(legal)?.[1] || null,
  })
  await link('property_has_address', 'property', 'address')
  await link('property_has_location', 'property', 'location')
  await writeJson('file', { name: 'Polk Property Appraiser GIS parcel', original_url: input.captures.sourceUrl })
  await link('property_has_file', 'property', 'file')
  await link('file_has_source_http_request', 'file', 'source_http_request')
  const sales = JSON.parse(await readCapture('sales')).features.map(f => f.attributes)
  if (sales.some(s => s.PARCEL_ID !== id)) throw Error('Sale belongs to a different parcel')
  // The schema accepts one transfer. Use the appraiser's sale day, which can precede recording.
  const deeds = sales.filter(s => /DEED|QUIT CLAIM/i.test(s.TRNS_DSCR) && s.PRICE > 0 && Number.isFinite(s.SALEDT))
    .sort((a, b) => b.SALEDT - a.SALEDT)
  if (!deeds.length || deeds[0].SALEDT === deeds[1]?.SALEDT) throw Error('No unique latest priced deed')
  const salesRequest = input.captures.captures.find(c => c.name === 'sales').request
  await writeJson('source_http_request_sales', salesRequest)
  await link('source_http_request_has_source_document', 'source_http_request_sales', input.capture_documents.sales)
  await writeJson('sales_history', {
    ownership_transfer_date: new Date(deeds[0].SALEDT).toISOString().slice(0, 10),
    purchase_price_amount: deeds[0].PRICE,
  })
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_source_http_request', 'sales_history', 'source_http_request_sales')
  await link('sales_history_has_file', 'sales_history', 'file')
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
