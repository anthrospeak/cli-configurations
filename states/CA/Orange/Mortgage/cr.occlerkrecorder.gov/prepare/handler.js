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

function iso(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Missing recording date')
  const d = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (new Date(d).toISOString().slice(0, 10) !== d) throw Error('Invalid recording date')
  return d
}
function collateral($, apn, site, number, recorded) {
  const body = $('p[itemprop="description"]')
  const text = body.text().replace(/\s+/g, ' ').trim()
  if (body.length !== 1 || (text.match(/NOTICE OF TRUSTEE['’]S SALE/gi) || []).length !== 1)
    throw Error('Expected a single trustee notice')
  const stamps = [
    ...text.matchAll(
      /Deed of Trust recorded ([\d/]+) as Instrument No\. (\d{13}) (?:in book ---, page--- and )?of Official Records in the office of the (?:County )?Recorder of Orange County, (?:State of )?California/gi,
    ),
  ]
  if (
    (text.match(/Instrument No\.\s*\d+/gi) || []).length !== 1 ||
    stamps.length !== 1 ||
    stamps[0][2] !== number ||
    iso(stamps[0][1]) !== recorded
  )
    throw Error('Notice differs from recorder instrument or date')
  const ids = [...text.matchAll(/\bA\.?P\.?N\.?:\s*(\d{3}-\d{3}-\d{2})\b/gi)]
  const addresses = [
    ...text.matchAll(
      /(?:Property Address: |common designation of real property: |purported to be: )([^,]+), ([^,]+), CA (\d{5})(?=\.? )/gi,
    ),
  ]
  const western = text.includes('Duly Appointed Trustee: Western Progressive, LLC')
  const clear = text.includes('CLEAR RECON CORP, as duly appointed trustee')
  const expect = western ? 2 : 1
  if (
    western === clear ||
    (text.match(/\bA\.?P\.?N\.?:/gi) || []).length !== expect ||
    ids.length !== expect ||
    addresses.length !== expect ||
    ids.some((m) => m[1].replace(/-/g, '') !== apn) ||
    [...text.matchAll(/\b\d{3}-\d{3}-\d{2}\b/g)].some((m) => m[0].replace(/-/g, '') !== apn)
  )
    throw Error('Ambiguous trustee or parcel')
  const abbreviations = {
    WEST: 'W',
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    DRIVE: 'DR',
    STREET: 'ST',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    COURT: 'CT',
    ROAD: 'RD',
    PLACE: 'PL',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
  }
  const street = (s) =>
    s
      .toUpperCase()
      .trim()
      .replace(/^(\d+) (NORTH|SOUTH|WEST|EAST) /, (_, n, d) => n + ' ' + abbreviations[d] + ' ')
      .replace(/ [A-Z]+$/, (w) => ' ' + (abbreviations[w.trim()] ?? w.trim()))
  if (
    site.Unit?.trim() ||
    addresses.some(
      ([, line, city, zip]) =>
        street(line) !== site.Address.trim() ||
        city.toUpperCase() !== site.City.trim() ||
        zip !== site.ZipCode,
    )
  )
    throw Error('Collateral address differs from county situs')
  const trustors = /(?:Trustor: |executed by: )(.+?) (?:Duly Appointed Trustee:|WILL SELL)/i.exec(
    text,
  )?.[1]
  return { trustors, trustee: western ? 'Western Progressive, LLC' : 'CLEAR RECON CORP' }
}

function encodeCapture(text) {
  const bytes = Buffer.from(text)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let encoded = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const block = (bytes[i] << 16) | (bytes[i + 1] << 8) | (bytes[i + 2] | 0)
    encoded += alphabet[block >>> 18] + alphabet[(block >>> 12) & 63]
    encoded += i + 1 < bytes.length ? alphabet[(block >>> 6) & 63] : '='
    encoded += i + 2 < bytes.length ? alphabet[block & 63] : '='
  }
  return encoded
}
export async function fetch({ input, tools, params = {} }) {
  const { apn, site } = await parcel(input, tools)
  // Seed ZIP inputs can supply the instrument and publication ID through --params.
  const number = input.instrument_number ?? params.instrument_number ?? input.request_identifier
  const id = input.notice_id ?? params.notice_id
  if (!/^\d{13}$/.test(number) || typeof number !== 'string' || !/^\d{5,10}$/.test(id))
    throw Error('Expected an instrument number and a CNPA notice ID')
  const { res, $, count } = await recorder(
    tools,
    'FromDocNum=' + number + '&ToDocNum=' + number + '&ERetrievalGroup=1&SearchMode=2',
  )
  if (
    count !== 1 ||
    $('.searchResultRow .DocTypeContainer p').text().trim() !== 'TRUST DEED' ||
    $('#EntityTitleDocNum_docNumber').text().trim() !== number
  )
    throw Error('Wrong trust deed')
  await tools.capture.save('instrument', res)
  // Public notice detail only. Schedule individual requests at least 20 seconds apart.
  const notice = await tools.http.get('https://www.capublicnotice.com/advert/-notices_' + id)
  if (notice.status !== 200) throw Error('Notice HTTP ' + notice.status)
  const html = notice.text().replace(/AIza[\w-]{35}/g, '[redacted]')
  collateral(tools.cheerio.load(html), apn, site, number, iso($('#recDate').text().trim()))
  await tools.capture.save('notice', { ...notice, encoded: encodeCapture(html) })
}
