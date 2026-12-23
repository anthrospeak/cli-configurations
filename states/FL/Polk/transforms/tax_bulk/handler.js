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
  if (retained && (Number(retained[2]) & 2)) return skip('ALREADY_PUBLISHED_OR_COMPLETED')
  if (typeof row.PROP_LOCATION !== 'string') return reject('MISSING_PROPERTY_ADDRESS')
  const site = /^(.+?)\s{2,}(.+?)\s+(\d{5})$/.exec(row.PROP_LOCATION?.trim())
  if (!site) return reject('INCOMPLETE_PROPERTY_ADDRESS')
  const physical = address(site[1], site[2] + ' FL ' + site[3])
  if (!physical) return reject('AMBIGUOUS_PROPERTY_ADDRESS')
  if ((row.SHORT_DESC != null && typeof row.SHORT_DESC !== 'string') ||
      (row.DOR_USECD != null && typeof row.DOR_USECD !== 'string')) return reject('INVALID_PARCEL_DETAILS')
  const legal = row.SHORT_DESC?.replace(/\s+/g, ' ').trim() || null
  if (typeof row.VLS_FRMTXRLL !== 'string') return reject('MISSING_TAX_ROLL')
  const year = /^(\d{4}) Final$/i.exec(row.VLS_FRMTXRLL?.trim())
  if (!year || +year[1] < 1800 || !Number.isFinite(row.ASSESSVAL) ||
      [row.ASSESSVAL,row.TOT_BLD_VAL,row.TOT_LND_VAL,row.TOTALVAL,row.EX_VAL,row.TAXVAL]
        .some(v => v != null && (!Number.isFinite(v) || v < 0))) return reject('INVALID_FINAL_ASSESSMENT')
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
  await writeJson('tax', {
    tax_year: Number(year[1]),
    property_assessed_value_amount: row.ASSESSVAL,
    property_building_amount: row.TOT_BLD_VAL,
    property_land_amount: row.TOT_LND_VAL,
    property_market_value_amount: row.TOTALVAL ?? undefined,
    property_exemption_amount: row.EX_VAL,
    property_taxable_value_amount: row.TAXVAL ?? undefined,
    monthly_tax_amount: null, period_start_date: null, period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_source_http_request', 'tax', 'source_http_request')
  await link('tax_has_file', 'tax', 'file')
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
