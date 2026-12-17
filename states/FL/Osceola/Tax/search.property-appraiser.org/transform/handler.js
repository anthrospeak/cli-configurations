// SitusStreet omits the city and ZIP. Some units follow the suffix without a marker.
function address(row) {
  const parts = (row.SitusStreet || '').trim().toUpperCase().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const prefix = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const suffixes = {
    ST: 'St', AVE: 'Ave', BLVD: 'Blvd', CT: 'Ct', CIR: 'Cir', RD: 'Rd', DR: 'Dr',
    LN: 'Ln', WAY: 'Way', PKWY: 'Pkwy', PL: 'Pl', HWY: 'Hwy', TRL: 'Trl',
    TER: 'Ter', LOOP: 'Loop', PT: 'Pt', RUN: 'Run', SQ: 'Sq', CV: 'Cv',
  }
  let unit = null
  if (parts.length > 2 && suffixes[parts[parts.length - 2]] && !direction.test(parts[parts.length - 1])) {
    unit = parts.pop().replace(/^#/, '') || null
  }
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix = parts.length > 1 ? suffixes[parts[parts.length - 1]] : null
  if (suffix) parts.pop()
  const city = row.situsCity?.trim().toUpperCase().replace(/\./g, '')
  const zip = String(row.situsZip || '').match(/^(\d{5})(?:-?(\d{4}))?$/)
  return {
    street_number: number, street_name: parts.some(s => direction.test(s)) ? null : parts.join(' ') || null,
    street_pre_directional_text: prefix, street_post_directional_text: post,
    street_suffix_type: suffix || null, unit_identifier: unit, route_number: null,
    city_name: city && /^[A-Z '-]+$/.test(city) ? city : null,
    postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null,
    county_name: 'Osceola', state_code: 'FL', country_code: 'US',
  }
}

function propertyType(row) {
  const use = (row.dorDesc || '').toUpperCase()
  if (/VACANT/.test(use)) return 'VacantLand'
  if (/TIME[ -]?SHARE/.test(use)) return 'Timeshare'
  if (/CONDOMINIUM/.test(use)) return 'Condominium'
  if (/TOWN[ -]?(HOUSE|HOME)/.test(use)) return 'Townhouse'
  if (/SINGLE[ -]FAMILY/.test(use)) return 'SingleFamily'
  if (/MOBILE HOME/.test(use) && !/PARK/.test(use)) return 'MobileHome'
  if (/DUPLEX/.test(use)) return 'Duplex'
  return row.numofbuildings > 0 ? 'Building' : 'LandParcel'
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const [row] = JSON.parse(await readCapture('parcel')).value
  const id = row.strap.trim()
  const request = input.captures.captures.find(c => c.name === 'parcel').request
  if (request.multiValueQueryString.$filter[0] !== "strap eq '" + id + "'") {
    throw Error('Parcel does not match request')
  }
  await writeJson('source_http_request', request)
  await writeJson('property', {
    parcel_identifier: id,
    property_type: propertyType(row),
    ...(propertyType(row) === 'VacantLand' && row.numofbuildings === 0 ? { build_status: 'VacantLand' } : {}),
    property_legal_description_text: row.Legals?.trim() || null,
    subdivision: row.subName?.trim() || null,
    property_structure_built_year: row.ayb || null,
    property_effective_built_year: row.eyb || null,
    number_of_units: Number.isInteger(row.livunits) ? row.livunits : null,
  })
  await writeJson('normalized_address', address(row))
  await writeJson('location', {
    latitude: row.lat || null, longitude: row.lon || null, block: null,
    lot: /\bLOT\s+([A-Z0-9-]+)\s*$/i.exec(row.Legals || '')?.[1] || null,
    section: id.slice(0, 2), township: id.slice(2, 4), range: id.slice(4, 6),
  })
  await writeRelationship({ type: 'property_has_address', name: 'rel_address', from: 'property', to: 'normalized_address' })
  await writeRelationship({ type: 'property_has_location', name: 'rel_location', from: 'property', to: 'location' })
  for (const from of ['property', 'normalized_address', 'location']) {
    await writeRelationship({
      type: from + '_has_source_http_request', name: 'rel_source_' + from,
      from, to: 'source_http_request',
    })
  }
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document',
      from: 'source_http_request', to: input.capture_documents.parcel,
    })
  }

  const history = JSON.parse(await readCapture('history')).value
  const source = input.captures.captures.find(c => c.name === 'history').request
  const filter = source.multiValueQueryString.$filter[0]
  if (filter !== request.multiValueQueryString.$filter[0] || !history?.length ||
      history.some(r => r.strap.trim() !== id)) throw Error('History does not match parcel')
  await writeJson('source_http_request_history', source)
  if (input.capture_documents) {
    await writeRelationship({
      type: 'source_http_request_has_source_document', name: 'rel_document_history',
      from: 'source_http_request_history', to: input.capture_documents.history,
    })
  }
  // The file is the appraiser's parcel-specific JSON response, preserved in the source document.
  await writeJson('file', {
    name: 'PropertyValues.json',
    original_url: source.url + '?%24filter=' + encodeURIComponent(filter).replace(/'/g, '%27'),
  })
  await writeRelationship({ type: 'property_has_file', name: 'rel_file', from: 'property', to: 'file' })
  await writeRelationship({
    type: 'file_has_source_http_request', name: 'rel_file_source', from: 'file', to: 'source_http_request_history',
  })
  // The working roll can already have advanced past the last certified year.
  // Give it the parcel request as provenance and never replace a history row.
  if (Number.isInteger(row.taxyear) && Number.isFinite(row.currTaxable)
      && !history.some(record => record.tax_yr === row.taxyear)) {
    await writeJson('tax_current', mapRecord({
      tax_yr: row.taxyear, tax_val: row.currTaxable, asd_val: row.currassessedvalue,
      jst_val: row.currJustValue, tot_bld_val: row.tot_bld_val, tot_lnd_val: row.tot_lnd_val,
    }))
    await writeRelationship({ type: 'property_has_tax', name: 'rel_tax_current', from: 'property', to: 'tax_current' })
    await writeRelationship({
      type: 'tax_has_source_http_request', name: 'rel_source_current', from: 'tax_current', to: 'source_http_request',
    })
  }
  for (const [index, record] of history.entries()) {
    const name = 'tax_' + (index + 1)
    await writeJson(name, mapRecord(record))
    await writeRelationship({ type: 'property_has_tax', name: 'rel_' + name, from: 'property', to: name })
    await writeRelationship({ type: 'tax_has_file', name: 'rel_file_' + name, from: name, to: 'file' })
    await writeRelationship({
      type: 'tax_has_source_http_request', name: 'rel_source_' + name,
      from: name, to: 'source_http_request_history',
    })
  }
}

function mapRecord(record) {
  if (!Number.isInteger(record.tax_yr) || !Number.isFinite(record.tax_val)) {
    throw Error('Missing tax year or taxable value')
  }
  // The PropertyValues endpoint reports valuations, not the bill or payments.
  const tax = {
    tax_year: record.tax_yr,
    property_taxable_value_amount: record.tax_val,
    property_building_amount: record.tot_bld_val ?? null,
    property_land_amount: record.tot_lnd_val ?? null,
    property_exemption_amount: record.ex_val ?? null,
    monthly_tax_amount: null, period_start_date: null, period_end_date: null,
  }
  if (Number.isFinite(record.asd_val)) tax.property_assessed_value_amount = record.asd_val
  if (Number.isFinite(record.jst_val)) tax.property_market_value_amount = record.jst_val
  return tax
}
