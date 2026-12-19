const cad = 'https://prod-container.trueprodigyapi.com'
export async function fetch({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(input.parcel_id)
  )
    throw Error('Expected only a string parcel_id')
  const id = input.parcel_id
  // The public portal initializes its anonymous session from the appraisal district name.
  // Keep it in memory for this fetch only. No session response or auth header is captured.
  const session = await tools.http.request({
    method: 'POST',
    url: cad + '/trueprodigy/cadpublic/auth/token',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ office: 'McLennan' }),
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
  const { results: rows, totalProperty } = result.json()
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    totalProperty?.propertyCount !== rows.length ||
    rows.some(
      (x) =>
        String(x.pid) !== id ||
        x.webSuppression !== 0 ||
        x.confidential !== 0 ||
        x.confidentialName,
    )
  )
    throw Error('Unavailable or inconsistent appraisal roll')
  await tools.capture.save('roll', result)

  const deeds = await tools.http.request({
    url: cad + '/public/property/' + id + '/deeds',
    headers: { authorization },
  })
  if (deeds.status === 204 && rows.every(x => !x.deedDt)) return
  if (deeds.status !== 200 || !Array.isArray(deeds.json().results))
    throw Error('MCAD deed history unavailable')
  const history = deeds.json().results
  if (history.some((x) => x.pid != null && String(x.pid) !== id))
    throw Error('Conflicting deed PID')
  await tools.capture.save('deeds', deeds)
}
