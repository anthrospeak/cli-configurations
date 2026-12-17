const gis =
  'https://services1.arcgis.com/PRoAPGnMSUqvTrzq/arcgis/rest/services/Tax_Parcel_view/FeatureServer/0/query'
const cad = 'https://prod-container.trueprodigyapi.com'
export async function fetch({ input, tools }) {
  const query = input.multiValueQueryString
  const where = (typeof query === 'string' ? JSON.parse(query) : query)?.where?.[0]
  const seed = where == null ? null : /^pid\s*=\s*(\d+)$/i.exec(where)?.[1]
  const ids = [input.parcel_id, input.parcel?.parcel_identifier, input.source_identifier, seed]
    .filter((x) => x != null)
    .map((x) => String(x).trim())
  const id = ids[0]
  if (
    !/^\d+$/.test(id) ||
    ids.some((x) => x !== id) ||
    (where != null && !seed) ||
    (input.county && !/^Montgomery(?: County)?$/i.test(input.county))
  )
    throw Error('Missing or conflicting Montgomery parcel ID')
  const feature = await tools.http.get(
    gis + '?where=pid%3D' + id + '&outFields=*&returnGeometry=false&f=json',
  )
  if (feature.status !== 200) throw Error('GIS HTTP ' + feature.status)
  const layer = feature.json()
  if (
    layer.exceededTransferLimit ||
    layer.features?.length !== 1 ||
    String(layer.features[0].attributes.pid) !== id
  )
    throw Error('Expected one matching GIS parcel')
  await tools.capture.save('gis', feature)
  // The public portal initializes its anonymous session from the appraisal district name.
  // Keep it in memory for this fetch only. No session response or auth header is captured.
  const session = await tools.http.request({
    method: 'POST',
    url: cad + '/trueprodigy/cadpublic/auth/token',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ office: 'Montgomery' }),
  })
  if (session.status !== 201) throw Error('MCAD portal HTTP ' + session.status)
  const authorization = session.json().user?.token
  if (!authorization) throw Error('Missing MCAD public session')
  const result = await tools.http.request({
    method: 'POST',
    url: cad + '/public/property/search',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ pid: { operator: '=', value: id } }),
  })
  if (result.status !== 200) throw Error('MCAD search HTTP ' + result.status)
  const rows = result.json().results
  if (!rows?.length || rows.some((x) => String(x.pid) !== id || x.webSuppression || x.confidential))
    throw Error('Unavailable or inconsistent appraisal roll')
  await tools.capture.save('roll', result)

  const url = input.notice_url
  const number = String(input.instrument_number ?? '')
  if (
    !/^https:\/\/adc-tenbox-prod\.imgix\.net\/resi\/propertyDocuments\/\d+\/NOTICE_OF_SALE\/[A-F0-9]{32}\.v\d+\.pdf$/.test(
      url,
    ) ||
    !/^20\d{8}$/.test(number)
  )
    throw Error('Supply one public trustee notice URL and the recorded security instrument number')
  const notice = await tools.http.get(url)
  if (notice.status !== 200 || notice.type !== 'application/pdf')
    throw Error('Expected a public notice PDF')
  await tools.capture.save('notice-' + number, notice)
}
