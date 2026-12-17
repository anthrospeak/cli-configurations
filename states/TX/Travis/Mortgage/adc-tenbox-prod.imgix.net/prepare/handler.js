const api = 'https://prod-container.trueprodigyapi.com'

function parcelId(row) {
  const ids = [row.parcel_id, row.source_identifier, row.parcel?.parcel_identifier, row.request_identifier]
    .filter(v => v != null)
  let query = row.multiValueQueryString ?? row.source_http_request?.multiValueQueryString
  if (typeof query === 'string') query = JSON.parse(query)
  if (query?.where) {
    const where = query.where
    if (!Array.isArray(where) || where.length !== 1) throw Error('Ambiguous Travis seed')
    ids.push(/^\s*PROP_ID\s*=\s*'?(\d+)'?\s*$/i.exec(where[0])?.[1])
  }
  if (new Set(ids).size !== 1 || typeof ids[0] !== 'string' || !/^\d+$/.test(ids[0]))
    throw Error('Expected one Travis property ID as text')
  return ids[0]
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  // TCAD issues an anonymous office session on the public search page.
  // Never capture the session response or forward it to other sites.
  const session = await tools.http.request({
    url: api + '/trueprodigy/cadpublic/auth/token', method: 'POST', json: { office: 'Travis' },
  })
  if (![200, 201].includes(session.status)) throw Error('TCAD unavailable ' + session.status)
  const token = session.json().user?.token
  if (!token) throw Error('TCAD public session unavailable')
  const headers = { Authorization: token }
  const search = await tools.http.request({
    url: api + '/public/property/search', method: 'POST', headers,
    json: { pid: { operator: '=', value: id } },
  })
  if (search.status !== 200) throw Error('TCAD search HTTP ' + search.status)
  const { results, totalProperty } = search.json()
  if (!results?.length || results.length !== Number(totalProperty?.propertyCount) ||
      results.some(x => String(x.pid) !== id || x.webSuppression || x.confidential))
    throw Error('Incomplete, suppressed or conflicting TCAD history')
  const active = results.filter(x => x.valueReady === 1 && x.active === 'Yes')
    .sort((a, b) => b.pYear - a.pYear)
  const site = active[0]
  if (!site || !site.streetPrimary || !site.geoID || site.primarySitus !== 1 ||
      active.some(x => x.geoID !== site.geoID || x.streetPrimary !== site.streetPrimary ||
        x.streetSecondary !== site.streetSecondary || x.zip !== site.zip))
    throw Error('Unresolved TCAD parcel or conflicting historical situs')
  await tools.capture.save('roll', search)

  const deeds = await tools.http.request({ url: api + '/public/property/' + id + '/deeds', headers })
  if (deeds.status !== 200 || !deeds.json().results?.length) throw Error('No TCAD deed history')
  await tools.capture.save('deeds', deeds)

  if (!site.city) {
    const permits = await tools.http.request({
      url: 'https://data.austintexas.gov/resource/3syk-w9eu.json',
      multiValueQueryString: { tcad_id: [site.geoID], $limit: ['50000'], $order: ['project_id'] },
    })
    if (permits.status !== 200) throw Error('Austin permits HTTP ' + permits.status)
    const rows = permits.json()
    if (!Array.isArray(rows) || rows.length >= 50000) throw Error('Incomplete Austin permit history')
    await tools.capture.save('permits', permits)
  }

  if (!/^https:\/\/adc-tenbox-prod\.imgix\.net\/resi\/propertyDocuments\/\d+\/NOTICE_OF_SALE\/[A-F0-9]{32}\.v\d+\.pdf$/.test(input.notice_url) ||
      typeof input.instrument_number !== 'string' || !/^\d{10}$/.test(input.instrument_number))
    throw Error('Provide a posted notice_url and original instrument_number')
  const pdf = await tools.http.get(input.notice_url)
  if (pdf.status !== 200 || pdf.type !== 'application/pdf') throw Error('Missing trustee notice PDF')
  await tools.capture.save('notice-' + input.instrument_number, pdf)
}
