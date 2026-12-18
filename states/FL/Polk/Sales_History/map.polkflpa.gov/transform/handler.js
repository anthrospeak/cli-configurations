export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = input.captures.captures.find(c => c.name === 'parcel').request
  const { features, exceededTransferLimit } = JSON.parse(await readCapture('parcel'))
  const row = features[0].attributes
  const id = row.PARCELID
  if (exceededTransferLimit || typeof id !== 'string' || /^0+$/.test(id) || request.multiValueQueryString.where.length !== 1 || features.length !== 1 || !/^\d{18}$/.test(id) || request.multiValueQueryString.where[0] !== "PARCELID = '" + id + "'") {
    throw Error('Parcel mismatch')
  }
  const site = /^(.+?)\s{2,}(.+?)\s+(\d{5})$/.exec(row.PROP_LOCATION?.trim())
  if (!site) throw Error('Expected separate street, city and ZIP on the parcel')
  const physical = address(site[1], site[2] + ' FL ' + site[3])
  const legal = row.SHORT_DESC?.replace(/\s+/g, ' ').trim() || null
  const salesRequest = input.captures.captures.find(c => c.name === 'sales').request
  const result = JSON.parse(await readCapture('sales'))
  const where = salesRequest.multiValueQueryString.where
  if (result.exceededTransferLimit || where.length !== 1 || where[0] !== "PARCEL_ID = '" + id + "'")
    throw Error('Incomplete or unrelated sales query')
  const sales = result.features.map(f => f.attributes)
  if (sales.some(s => s.PARCEL_ID !== id)) throw Error('Sale belongs to a different parcel')
  // A life estate, lien or miscellaneous instrument need not convey ownership.
  const deeds = sales.filter(s => /^(?:[A-Z ]*\bDEED|QUIT CLAIM)$/i.test(s.TRNS_DSCR?.trim()) &&
    Number.isFinite(s.PRICE) && s.PRICE > 0 && Number.isInteger(s.SALEDT))
  for (const deed of deeds) {
    const date = new Date(deed.SALEDT)
    if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1800 || date.getUTCFullYear() > 2100)
      throw Error('Invalid sale date')
  }
  deeds.sort((a,b) => b.SALEDT - a.SALEDT)
  if (!deeds.length || deeds[0].SALEDT === deeds[1]?.SALEDT) throw Error('No unique latest priced deed')
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  const use = /^(\d{4})\b/.exec(row.DOR_USECD?.trim())?.[1]
  const property = {
    property_type: 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: legal,
    subdivision: /^(.+?)\s+PB\s+\d+\b/i.exec(legal)?.[1],
  }
  if (/^01/.test(use)) {
    property.property_usage_type = 'Residential'
  }
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request')
  await writeJson('address', physical)
  await writeJson('location', {
    range: id.slice(0, 2), township: id.slice(2, 4), section: id.slice(4, 6),
    lot: /\bLOT\s+([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null,
    block: /\bBLK\s+([A-Z0-9]+)\b/i.exec(legal)?.[1] || null,
  })
  await link('property_has_address', 'property', 'address')
  await link('property_has_location', 'property', 'location')
  await writeJson('file', { name: 'Polk Property Appraiser GIS parcel', original_url: input.captures.sourceUrl })
  await link('property_has_file', 'property', 'file')
  await link('file_has_source_http_request', 'file', 'source_http_request')
  await writeJson('source_http_request_sales', salesRequest)
  await link('source_http_request_has_source_document', 'source_http_request_sales', input.capture_documents.sales)
  const seen = new Set()
  for (const transfer of deeds) {
    const date = new Date(transfer.SALEDT).toISOString().slice(0, 10)
    // The group has no deed relationship. Different instruments with the
    // same date and consideration hash to one identical sales history.
    const key = date + ':' + transfer.PRICE
    if (seen.has(key)) continue
    const sale = seen.size ? 'sales_history_' + (seen.size + 1) : 'sales_history'
    seen.add(key)
    await writeJson(sale, { ownership_transfer_date: date, purchase_price_amount: transfer.PRICE })
    await link('sales_history_has_source_http_request', sale, 'source_http_request_sales')
  }
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file')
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
