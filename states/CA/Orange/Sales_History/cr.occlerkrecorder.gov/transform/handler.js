import * as cheerio from 'cheerio'
function iso(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Missing recording date')
  const d = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (new Date(d).toISOString().slice(0, 10) !== d) throw Error('Invalid recording date')
  return d
}
// APN searches also return substitutions of trustee, which do not convey title.
const deedTypes = new Map([
  ['DEED', 'Miscellaneous'],
  ['GRANT DEED', 'Grant Deed'],
  ['TRUSTEES DEED', "Trustee's Deed"],
  ['QUITCLAIM DEED', 'Quitclaim Deed'],
  ['QUIT CLAIM DEED', 'Quitclaim Deed'],
  ['INTERSPOUSAL TRANSFER DEED', 'Interspousal Transfer Deed'],
  ['TAX DEED', 'Tax Deed'],
])
function instruments($, apn) {
  const rows = $('.searchResultRow')
  if (
    $('#BookingByParcelNumber1_parcelNumber').text().trim() !== apn ||
    rows.length !== Number($('#SearchResultsTitle1_resultCount').text().trim())
  )
    throw Error('Wrong recorder parcel or truncated results')
  const seen = new Set()
  const deeds = []
  for (const node of rows.toArray()) {
    const entry = $(node)
    const labels = entry
      .find('.DocTypeContainer p')
      .toArray()
      .map((p) => $(p).text().trim())
    if (!labels.length) throw Error('Unrecognized document row')
    const types = labels.filter((s) => deedTypes.has(s))
    if (!types.length) continue
    const number = entry.find('#EntityTitleDocNum_docNumber').text().trim()
    const date = iso(entry.find('#recDate').text().trim())
    if (types.length !== 1 || !/^\d{9,13}$/.test(number) || seen.has(number))
      throw Error('Ambiguous transfer record')
    seen.add(number)
    deeds.push({
      node,
      number,
      date,
      label: types[0],
      pages: entry.find('#numOfPages').text().trim(),
    })
  }
  return deeds.sort((a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number))
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const data = JSON.parse(await readCapture('parcel'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.ASSESSMENT_NO
  if (
    !/^\d{3}-\d{3}-\d{2}$/.test(id) ||
    data.exceededTransferLimit ||
    data.features.length !== 1 ||
    request('parcel').multiValueQueryString.where[0] !== "ASSESSMENT_NO='" + id + "'"
  )
    throw Error('Ambiguous or mismatched APN')
  const apn = id.replace(/-/g, '')
  for (const raw of [
    input.parcel?.parcel_identifier,
    input.property?.parcel_identifier,
    input.parcel_id,
  ]) {
    if (raw != null && raw !== id && raw !== apn) throw Error('Seed APN mismatch')
  }
  const { x, y } = feature.centroid
  const points = JSON.parse(await readCapture('situs'))
  const matches = points.features.filter(
    ({ attributes: a }) =>
      [a.Address?.trim(), a.City?.trim()].join(' ') === row.SITE_ADDRESS.trim(),
  )
  const site = matches[0]?.attributes
  if (
    points.exceededTransferLimit ||
    matches.length !== 1 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    request('situs').multiValueQueryString.geometry[0] !== x + ',' + y ||
    site.StateAbbr !== 'CA' ||
    !/^\d{5}$/.test(site.ZipCode) ||
    site.Unit?.trim() ||
    site.Address.trim() !== site.AddressNumber + ' ' + site.StreetName.trim()
  )
    throw Error('Missing, multi-unit or conflicting address point')
  const parts = site.StreetName.trim().split(/\s+/)
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 2 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row'
      .split(' ')
      .find((v) => v.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  if (!parts.length || parts.some((s) => direction.test(s))) throw Error('Ambiguous street')
  const address = {
    country_code: 'US',
    state_code: 'CA',
    county_name: 'Orange',
    city_name: site.City.trim(),
    street_number: String(site.AddressNumber),
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    postal_code: site.ZipCode,
    plus_four_postal_code: null,
    unit_identifier: null,
    route_number: null,
  }
  for (const seed of [input.address, input.normalized_address]) {
    if (!seed) continue
    for (const [k, v] of Object.entries(address))
      if (seed[k] != null && String(seed[k]).trim().toUpperCase() !== String(v ?? '').toUpperCase())
        throw Error('Seed address mismatch: ' + k)
  }
  const gis = await source('parcel')
  const point = await source('situs')
  await writeJson('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', gis)
  await link('normalized_address_has_source_http_request', 'normalized_address', point)

  const year =
    /^(18|19|20)\d\d$/.test(row.YEAR_BUILT) && Number(row.YEAR_BUILT) <= new Date().getUTCFullYear()
      ? Number(row.YEAR_BUILT)
      : null
  await writeJson('property', {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: 'LandParcel',
    ...(year && { build_status: 'Improved', property_structure_built_year: year }),
  })
  await link('property_has_source_http_request', 'property', gis)

  await writeJson('location', {
    longitude: x,
    latitude: y,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  })
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', gis)
  await link('property_has_address', 'property', 'normalized_address')

  const $ = cheerio.load(await readCapture('transfers'))
  if (
    request('transfers').body !==
    'ParcelNumber=' + apn + '&ERetrievalGroup=1&SearchMode=7&IsNewSearch=true'
  )
    throw Error('Wrong index query')
  const deeds = instruments($, apn)
  const index = await source('transfers')
  // The index reports recording dates, without prices or closing dates.
  // Each instrument retains its own file reference, even for same-day transfers.
  const dates = new Map()
  for (const deed of deeds) {
    const file = 'file_' + deed.number
    await writeJson(file, {
      name:
        'Orange County recorder index — ' +
        deed.label +
        ' ' +
        deed.number +
        ' recorded ' +
        deed.date +
        ' (' +
        deed.pages +
        ' pages)',
      original_url: 'https://cr.occlerkrecorder.gov/RecorderWorksInternet/',
    })
    await link('property_has_file', 'property', file)
    await link('file_has_source_http_request', file, index)
    let sale = dates.get(deed.date)
    if (!sale) {
      sale = 'sales_history_' + (dates.size + 1)
      dates.set(deed.date, sale)
      await writeJson(sale, { ownership_transfer_date: deed.date })
      await link('sales_history_has_source_http_request', sale, index)

      // Both relationships are singletons in Sales History. Point at the latest
      // indexed conveyance, and retain every older date through its source.
      if (dates.size === 1) {
        await link('property_has_sales_history', 'property', sale)
        await link('sales_history_has_file', sale, file)
      }
    }
  }
  if (!deeds.length) throw Error('No transfer instrument indexed')
}
