const layers = 'https://www.ocgis.com/arcpub/rest/services/Map_Layers/'
function assessmentNumber(input) {
  const ids = [
    input.parcel_id,
    input.parcel?.parcel_identifier,
    input.property?.parcel_identifier,
    input.source_identifier,
  ].filter((x) => x != null)
  if (!ids.length || /^(?:\d{8}|\d{3}-\d{3}-\d{2})$/.test(input.request_identifier))
    ids.push(input.request_identifier)
  if (ids.some((x) => typeof x !== 'string' || !/^(?:\d{8}|\d{3}-\d{3}-\d{2})$/.test(x)))
    throw Error('Expected an Orange County APN string')
  const apn = ids[0].replace(/-/g, '')
  if (ids.some((x) => x.replace(/-/g, '') !== apn))
    throw Error('Conflicting input parcel identifiers')
  return apn
}
async function parcel(input, tools) {
  const apn = assessmentNumber(input)
  const id = apn.replace(/^(\d{3})(\d{3})(\d{2})$/, '$1-$2-$3')
  const response = await tools.http.get(
    layers +
      'Parcels/FeatureServer/0/query?where=' +
      encodeURIComponent("ASSESSMENT_NO='" + id + "'") +
      '&outFields=*&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
  )
  if (response.status !== 200) throw Error('OCGIS HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  const parcel = features?.[0]
  const site = parcel?.attributes.SITE_ADDRESS?.trim()
  if (
    exceededTransferLimit ||
    features?.length !== 1 ||
    parcel.attributes.ASSESSMENT_NO !== id ||
    !/^\d+ /.test(site)
  )
    throw Error('Expected one matching parcel with a situs')
  const { x, y } = parcel.centroid
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('Missing parcel centroid')
  await tools.capture.save('parcel', response)
  // Restrict to the same house number within 50 m of the parcel centroid.
  // Require the complete address and city to match, never pick the nearest point.
  const point = await tools.http.get(
    layers +
      'Address_Point_Final_Planning_Addressing/FeatureServer/0/query?geometry=' +
      x +
      ',' +
      y +
      '&geometryType=esriGeometryPoint&inSR=4326&distance=50&units=esriSRUnit_Meter&where=AddressNumber%3D' +
      site.split(' ')[0] +
      '&outFields=AddressNumber,StreetName,Unit,ZipCode,Address,City,StateAbbr&returnGeometry=false&f=json',
  )
  if (point.status !== 200) throw Error('Address point HTTP ' + point.status)
  const hits = point.json()
  const rows = hits.features?.filter(
    ({ attributes: a }) => [a.Address?.trim(), a.City?.trim()].join(' ') === site,
  )
  if (hits.exceededTransferLimit || rows?.length !== 1)
    throw Error('Missing or ambiguous address point')
  const a = rows[0].attributes
  if (a.Unit?.trim() || a.StateAbbr !== 'CA' || !/^\d{5}$/.test(a.ZipCode))
    throw Error('Unit or incomplete address point')
  for (const seed of [input.address, input.normalized_address]) {
    if (!seed) continue
    const fields = {
      street_number: a.AddressNumber,
      city_name: a.City.trim(),
      state_code: a.StateAbbr,
      postal_code: a.ZipCode,
      county_name: 'Orange',
      country_code: 'US',
    }
    for (const [k, v] of Object.entries(fields)) {
      if (seed[k] != null && String(seed[k]).trim().toUpperCase() !== String(v).toUpperCase())
        throw Error('Seed mismatch: ' + k)
    }
    const street = [
      seed.street_pre_directional_text,
      seed.street_name,
      seed.street_suffix_type,
      seed.street_post_directional_text,
    ]
      .filter(Boolean)
      .join(' ')
      .toUpperCase()
    if (seed.unit_identifier || (street && street !== a.StreetName.trim()))
      throw Error('Seed street or unit mismatch')
  }
  await tools.capture.save('situs', point)
  return { apn, site: rows[0].attributes }
}

// RecorderWorks uses a transient anonymous session. Save only the public index response.
async function recorder(tools, body) {
  const root = 'https://cr.occlerkrecorder.gov/RecorderWorksInternet/'
  const start = await tools.http.get(root)
  if (start.status !== 200 || !start.text().includes('RecorderWorks'))
    throw Error('Cannot open recorder search')
  const res = await tools.http.request({
    url: root + 'Presentors/AjaxPresentor.aspx',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body + '&IsNewSearch=true',
  })
  if (res.status !== 200) throw Error('Recorder HTTP ' + res.status)
  const $ = tools.cheerio.load(res.text())
  const count = Number($('#SearchResultsTitle1_resultCount').text().trim())
  if ($('#SearchResultsTitle1_resultCount').length !== 1 || count !== $('.searchResultRow').length)
    throw Error('Missing or partial recorder index')
  return { res, $, count }
}

export async function fetch({ input, tools }) {
  const { apn } = await parcel(input, tools)
  const value = await tools.http.get('https://assessedvalue.ocassessor.gov/query.php?apn=' + apn)
  if (value.status !== 200 || value.json()?.data?.apn !== apn)
    throw Error('No matching secured roll entry')
  await tools.capture.save('assessment', value)

  const { res, $ } = await recorder(
    tools,
    'ParcelNumber=' + apn + '&ERetrievalGroup=1&SearchMode=7',
  )
  if ($('#BookingByParcelNumber1_parcelNumber').text().trim() !== apn)
    throw Error('Recorder returned another parcel')
  await tools.capture.save('transfers', res)
}
