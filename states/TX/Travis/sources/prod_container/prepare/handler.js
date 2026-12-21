const api = 'https://prod-container.trueprodigyapi.com'

async function acquireParcel({ input, params = {}, tools }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !/^[1-9]\d*$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params).length
  )
    throw Error('Expected only a Travis parcel_id as text')
  // TCAD issues an anonymous office session on the public search page.
  // Never capture the session response or forward it to other sites.
  const session = await tools.http.request({
    url: api + '/trueprodigy/cadpublic/auth/token',
    method: 'POST',
    json: { office: 'Travis' },
  })
  if (![200, 201].includes(session.status)) throw Error('TCAD unavailable ' + session.status)
  const token = session.json().user?.token
  if (!token) throw Error('TCAD public session unavailable')
  const headers = { Authorization: token }
  const search = await tools.http.request({
    url: api + '/public/property/search',
    method: 'POST',
    headers,
    json: { pid: { operator: '=', value: id } },
  })
  if (search.status !== 200) throw Error('TCAD search HTTP ' + search.status)
  const { results, totalProperty } = search.json()
  if (
    !Array.isArray(results) ||
    !results.length ||
    results.length !== Number(totalProperty?.propertyCount) ||
    results.some((x) => String(x.pid) !== id || x.webSuppression || x.confidential)
  )
    throw Error('Incomplete, suppressed or conflicting TCAD history')
  const active = results
    .filter((x) => x.valueReady === 1 && x.active === 'Yes')
    .sort((a, b) => b.pYear - a.pYear)
  const site = active[0]
  if (
    !site ||
    !site.streetPrimary ||
    !site.geoID ||
    site.propType !== 'R' ||
    !site.streetName ||
    !site.streetNum ||
    !/^[1-9]\d*[A-Z]?$/.test(site.streetNum) ||
    !/^(?!00000|99999)\d{5}(-\d{4})?$/.test(site.zip) ||
    /^(?:UNKNOWN|UNASSIGNED|NONE|TBD|N\/?A|NULL|NO ADDRESS|NOT AVAILABLE|UNAVAILABLE)$/i.test(
      site.streetName.trim()
    ) ||
    new Set(active.map((x) => x.pYear)).size !== active.length ||
    site.primarySitus !== 1 ||
    results.some(
      (x) =>
        x.propType !== 'R' ||
        x.geoID !== site.geoID ||
        x.streetPrimary !== site.streetPrimary ||
        x.primarySitus !== 1 ||
        x.state !== 'TX' ||
        x.streetSecondary !== site.streetSecondary ||
        x.condoUnit !== site.condoUnit ||
        x.mhSpaceNum ||
        x.fullSitus !== site.fullSitus ||
        x.zip !== site.zip ||
        x.city !== site.city ||
        x.streetName !== site.streetName ||
        x.streetNum !== site.streetNum ||
        x.streetSuffix !== site.streetSuffix ||
        x.streetPrefix !== site.streetPrefix
    )
  )
    throw Error('Unresolved TCAD parcel or conflicting historical situs')
  const unit = site.streetSecondary?.trim().match(/^(?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/i)?.[1]
  if ((site.streetSecondary && !unit) || (site.condoUnit && site.condoUnit !== unit))
    throw Error('Unresolved TCAD unit')
  await tools.capture.save('roll', search)

  const deeds = await tools.http.request({ url: api + '/public/property/' + id + '/deeds', headers })
  if (deeds.status !== 200) throw Error('TCAD deed HTTP ' + deeds.status)
  const rows = deeds.json().results
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.some((d) => !d.deedID || (d.pid != null && String(d.pid) !== id)) ||
    new Set(rows.map((d) => String(d.deedID))).size !== rows.length ||
    (site.deedDt && !rows.some((d) => d.deedDt === site.deedDt))
  )
    throw Error('Missing or conflicting TCAD deed history')
  await tools.capture.save('deeds', deeds)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
