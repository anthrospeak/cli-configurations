async function situs(readCapture, id, request, reportedStreet) {
  const filter = request?.multiValueQueryString?.where
  if (
    request?.method !== 'GET' ||
    request.url !==
      'https://gis.conserveriverside.com/arcgis/rest/services/PublicServices/Parcel_Info_Public/FeatureServer/0/query' ||
    filter?.length !== 1 ||
    filter[0] !== "apn='" + id + "'"
  )
    throw Error('Situs request does not identify this parcel')
  const { features, exceededTransferLimit } = JSON.parse(await readCapture('situs'))
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.apn !== id)
    throw Error('Mismatched situs parcel')
  const a = features[0].attributes
  const clean = (value) =>
    String(value ?? '')
      .trim()
      .toUpperCase() || null
  const direction = (value) =>
    /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(clean(value)) ? clean(value) : null
  const zip = clean(a.zip_code)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  // Riverside County Road Standards, street name signs, use TR for Trail.
  const suffix = clean(a.street_type) === 'TR' ? 'TRL' : clean(a.street_type)
  const types =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'.split(
      ' ',
    )
  const city = clean(a.city)
  const number = clean(a.street_number)
  const street = clean(a.street_name)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number ?? '') ||
    !street ||
    /^(UNKNOWN|UNASSIGNED|NONE|N\/A|TBD|0)$/.test(street)
  )
    throw Error('Missing property street in parcel situs')
  const line = [
    number,
    a.street_predirection,
    street,
    a.street_type,
    a.street_suffix,
    a.unit_number,
  ]
    .filter(Boolean)
    .join(' ')
  const normalize = (value) =>
    clean(value)
      ?.replace(/[.#,]/g, ' ')
      .replace(/\b(?:UNIT|APT|SUITE)\s+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  if (clean(reportedStreet) && normalize(reportedStreet) !== normalize(line))
    throw Error('Source street or unit conflicts with parcel situs')
  return {
    street_number: clean(a.street_number),
    street_pre_directional_text: direction(a.street_predirection),
    street_name: clean(a.street_name),
    street_suffix_type: types.find((type) => type.toUpperCase() === suffix) ?? null,
    street_post_directional_text: direction(a.street_suffix),
    unit_identifier: clean(a.unit_number),
    route_number: null,
    city_name: city && /^[A-Z '-]+$/.test(city) ? city : null,
    county_name: 'Riverside',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const rows = JSON.parse(await readCapture('assessment'))
  const request = input.captures.captures.find((entry) => entry.name === 'assessment')?.request
  const id = rows[0]?.Account
  if (
    rows.length !== 1 ||
    !/^\d{9}$/.test(id) ||
    request?.method !== 'POST' ||
    request.url !== 'https://rivcoview.rivcoacr.org/data/ajaxcalls/db/getData.php' ||
    request.body !== 'qtype=assessment_info&field=mv_Location%3APIN&value=' + id
  )
    throw Error('Assessment and requested Riverside APN do not match')

  const row = rows[0]
  const link = (type, from, to) => writeRelationship({ type, name: from + '_has_' + to, from, to })
  await writeJson('source_http_request', request)
  const site = input.captures.captures.find((entry) => entry.name === 'situs')
  await writeJson('source_http_request_situs', site.request)
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.assessment,
    )
    await link(
      'source_http_request_has_source_document',
      'source_http_request_situs',
      input.capture_documents.situs,
    )
  }

  const legal = row.LegalDescription?.trim() || null
  // Restrict extraction to an unambiguous single-lot tract description.
  const plat =
    /^(?:[.\d]+ ACRES (?:M\/L )?IN )?LOT (\d+) MB \d+\/\d+ TR (\d+(?:-\d+)?)(?: & INT IN COMMON AREAS)?$/i.exec(
      legal,
    )
  const buildings = Array.isArray(row.imprv) ? row.imprv : []
  // A separately assessed residential garage is not a second dwelling.
  const candidates = buildings.filter(
    (b) =>
      !Array.isArray(b.details) ||
      !b.details.some(
        (item) => item.label === 'Building Type' && item.value === 'Residential Garage',
      ),
  )
  const building = candidates.length === 1 ? candidates[0] : null
  const detail = (label) => {
    if (!Array.isArray(building?.details)) return null
    const matches = building.details.filter((item) => item.label === label)
    return matches.length === 1 ? matches[0].value : null
  }
  const built = detail('Year Built')
  const type = detail('Building Type')
  const manufactured = /Manufactured Home/i.test(type)
  const dwelling = manufactured || /Single Family Residence/i.test(type)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (plat) property.subdivision = 'TR ' + plat[2]
  if (dwelling) {
    property.property_type = manufactured ? 'ManufacturedHome' : 'SingleFamily'
    property.property_usage_type = 'Residential'
    if (/Double-Wide Manufactured Home/i.test(type))
      property.structure_form = 'ManufacturedHousingMultiWide'
    if (/^[1-9]\d{3}$/.test(built)) {
      property.property_structure_built_year = Number(built)
      property.build_status = 'Improved'
    }
  }
  await writeJson('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request')

  await writeJson('normalized_address', await situs(readCapture, id, site.request, row.address))
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_situs',
  )
  await link('property_has_address', 'property', 'normalized_address')
  const lat = Number(row.lat)
  const lon = Number(row.lng)
  if (!(row.lat && row.lng && Math.abs(lat) <= 90 && Math.abs(lon) <= 180))
    throw Error('Assessment is missing required coordinates')
  await writeJson('location', {
    latitude: lat,
    longitude: lon,
    township: null,
    range: null,
    section: null,
    block: null,
    ...(plat ? { lot: plat[1] } : {}),
  })
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', 'source_http_request')

  await writeJson('file', {
    name: 'RivCoView property report ' + id,
    original_url: 'https://rivcoview.rivcoacr.org/#/Property-Search/' + id,
  })
  await link('property_has_file', 'property', 'file')
  await link('file_has_source_http_request', 'file', 'source_http_request')
  const amount = (value) => {
    const raw = String(value ?? '')
      .replace(/[$,]/g, '')
      .trim()
    return /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : null
  }

  const selected = row.sales ?? []
  const sales = new Map()
  for (const sale of selected) {
    if (sale.id !== id) throw Error('Sale does not belong to the assessment')
    const parts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(sale.saledate)
    if (!parts) throw Error('Unexpected RivCoView sale date')
    const date = parts[3] + '-' + parts[1] + '-' + parts[2]
    const price = amount(sale.SalePrice)
    const entity = { ownership_transfer_date: date }
    if (price !== null && price > 0) entity.purchase_price_amount = price
    const instrument = sale.DocNumber
    sales.set(JSON.stringify([date, price, instrument]), { date, entity, instrument })
  }

  if (!sales.size) throw Error('No sales history reported for this APN')
  // Only the latest transfer can own the direct
  // property link. Each distinct transfer retains the report as its source.
  const ordered = Array.from(sales.values()).sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : 0,
  )
  for (const [index, sale] of ordered.entries()) {
    const name = index ? 'sales_history_' + (index + 1) : 'sales_history'
    await writeJson(name, sale.entity)
    await link('sales_history_has_source_http_request', name, 'source_http_request')
  }
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file')
}
