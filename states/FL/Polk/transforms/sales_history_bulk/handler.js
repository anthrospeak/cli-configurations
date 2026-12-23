export async function handler({ input, readCapture, writeJson, writeRelationship, skip, reject }) {
  const request = input.captures.captures.find(c => c.name === 'parcel')?.request
  const assembly = input.captures.assembly
  const parcel = JSON.parse(await readCapture('parcel'))
  if (parcel?.error || parcel?.exceededTransferLimit || !Array.isArray(parcel?.features) || parcel.features.length !== 1)
    return reject('INVALID_PARCEL_RESULT')
  const row = parcel.features[0]?.attributes
  const id = row?.PARCELID
  const key = assembly?.record_key
  const retained = typeof key === 'string' && /^(\d{18}):retained:([1-6])$/.exec(key)
  if (typeof id !== 'string' || /^0+$/.test(id) || !/^\d{18}$/.test(id) ||
      assembly?.dataset !== 'parcel_history' || assembly.assembler !== 'group_parcels' ||
      (retained ? retained[1] : key) !== id || input.captures.request_identifier !== key ||
      request?.url !== 'https://map.polkflpa.gov/proxy.ashx' ||
      request.multiValueQueryString?.['https://gissrvr/arcgis/rest/services/WebSite/WebSiteQueryNew/MapServer/0/query?f']?.[0] !== 'json')
    return reject('PARCEL_IDENTIFIER_MISMATCH')
  if (retained && (Number(retained[2]) & 4)) return skip('ALREADY_PUBLISHED_OR_COMPLETED')
  if (typeof row.PROP_LOCATION !== 'string') return reject('MISSING_PROPERTY_ADDRESS')
  const site = /^(.+?)\s{2,}(.+?)\s+(\d{5})$/.exec(row.PROP_LOCATION?.trim())
  if (!site) return reject('INCOMPLETE_PROPERTY_ADDRESS')
  const physical = address(site[1], site[2] + ' FL ' + site[3])
  if (!physical) return reject('AMBIGUOUS_PROPERTY_ADDRESS')
  if ((row.SHORT_DESC != null && typeof row.SHORT_DESC !== 'string') ||
      (row.DOR_USECD != null && typeof row.DOR_USECD !== 'string')) return reject('INVALID_PARCEL_DETAILS')
  const legal = row.SHORT_DESC?.replace(/\s+/g, ' ').trim() || null
  const pages = input.captures.captures.filter(c => /^sales(?:_\d+)?$/.test(c.name))
  if (!pages.length) return reject('INVALID_SALES_RESULT')
  const deeds = []
  for (const { name, request } of pages) {
    const result = JSON.parse(await readCapture(name))
    if (request?.url !== 'https://map.polkflpa.gov/proxy.ashx' ||
        request.multiValueQueryString?.['https://gissrvr/arcgis/rest/services/WebSite/WebSiteQueryNew/MapServer/3/query?f']?.[0] !== 'json' ||
        result?.error || result?.exceededTransferLimit || !Array.isArray(result?.features))
      return reject('INVALID_SALES_RESULT')
    for (const feature of result.features) {
      const sale = feature?.attributes
      if (sale?.PARCEL_ID !== id) return reject('SALES_PARCEL_MISMATCH')
      if (typeof sale.TRNS_DSCR !== 'string' || !sale.TRNS_DSCR.trim()) return reject('MISSING_TRANSFER_TYPE')
      // A life estate, lien or miscellaneous instrument need not convey ownership.
      if (!/^(?:[A-Z ]*\bDEED|QUIT CLAIM)$/i.test(sale.TRNS_DSCR.trim())) continue
      if (!Number.isFinite(sale.PRICE) || sale.PRICE < 0) return reject('INVALID_SALE_PRICE')
      if (sale.PRICE === 0) continue
      if (!Number.isInteger(sale.SALEDT)) return reject('INVALID_SALE_DATE')
      const date = new Date(sale.SALEDT)
      if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1800 || date.getUTCFullYear() > 2100)
        return reject('INVALID_SALE_DATE')
      deeds.push({ ...sale, source: 'source_http_request_' + name })
    }
  }
  if (!deeds.length) return skip('NO_QUALIFYING_SALE')
  deeds.sort((a,b) => b.SALEDT - a.SALEDT)
  if (deeds[0].SALEDT === deeds[1]?.SALEDT) return reject('AMBIGUOUS_LATEST_DEED')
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
  const query = request.multiValueQueryString
  const url = request.url + '?https://gissrvr/arcgis/rest/services/WebSite/WebSiteQueryNew/MapServer/0/query?f=json' +
    '&where=' + encodeURIComponent(query.where[0]).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29') + '&returnGeometry=false&outFields=' +
    query.outFields[0] + '&orderByFields=OBJECTID%20ASC&resultRecordCount=5000'
  await writeJson('file', { name: 'Polk Property Appraiser GIS parcel', original_url: url })
  await link('property_has_file', 'property', 'file')
  await link('file_has_source_http_request', 'file', 'source_http_request')
  for (const { name, request } of pages) {
    const source = 'source_http_request_' + name
    await writeJson(source, request)
    await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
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
    await link('sales_history_has_source_http_request', sale, transfer.source)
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
      /^(?:NULL|NONE|UNKNOWN|TBD|UNAVAILABLE)$/.test(city[1])) return null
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
    return null
  return {
    county_name: 'Polk', state_code: 'FL', country_code: 'US',
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix, unit_identifier: unit?.[1] || null, route_number: null,
  }
}
