const endpoint =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

function read(capture, where, options, tools) {
  const { method, url, multiValueQueryString: query } = capture.request ?? {}
  const expected = { f: 'json', where, ...options }
  if (url !== endpoint || method !== 'GET' ||
      Object.keys(query ?? {}).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([k, v]) =>
        Array.isArray(query[k]) && query[k].length === 1 && query[k][0] === v))
    throw Error('Unexpected parcel query for ' + capture.name)
  const data = JSON.parse(tools.readText(capture))
  if (!data || data.error) throw Error('Parcel export error')
  return data
}

export async function assemble({ sources, params, tools, emit }) {
  const inputs = sources.gis_pages
  if (inputs?.length !== 1 || !(inputs[0].captures?.length > 1))
    throw Error('Expected a parcel count and pages from one export')
  const [countCapture, ...pages] = inputs[0].captures
  const base = countCapture.request?.multiValueQueryString?.where?.[0]
  if (countCapture.name !== 'count' || typeof base !== 'string' ||
      !(base === '1=1' || /^APN IN \('\d{9}'(?:,'\d{9}'){0,99}\)$/.test(base)))
    throw Error('Missing parcel count selector')
  const ids = base === '1=1' ? null : base.match(/\d{9}/g)
  if (Object.keys(params ?? {}).some(k => k !== 'verification_ids') ||
      (params?.verification_ids !== undefined &&
        JSON.stringify(params.verification_ids) !== JSON.stringify(ids)))
    throw Error('Unexpected verification selectors')
  const { count } = read(countCapture, base, { returnCountOnly: 'true' }, tools)
  if (!Number.isSafeInteger(count) || count < 1) throw Error('Invalid parcel count')

  // The direct query requires one feature per APN. Detect duplicates across
  // pages before emitting anything, including when they are not adjacent.
  const seen = new Map()
  const stats = { rows: 0, records: 0, invalid_apn: 0, duplicate_apn_rows: 0 }
  let last = 0
  for (const [index, page] of pages.entries()) {
    if (page.name !== 'page-' + String(index + 1).padStart(6, '0'))
      throw Error('Missing or out-of-order parcel page')
    const where = !last ? base : (ids ? '(' + base + ') AND ' : '') + 'OBJECTID > ' + last
    const data = read(page, where, {
      outFields: '*', orderByFields: 'OBJECTID ASC', resultType: 'standard',
      resultRecordCount: '10000', returnGeometry: 'false', returnCentroid: 'true', outSR: '4326',
    }, tools)
    if (!Array.isArray(data.features) || !data.features.length || data.features.length > 10000 ||
        data.spatialReference?.wkid !== 4326 ||
        (index === pages.length - 1 && data.exceededTransferLimit === true))
      throw Error('Invalid or truncated parcel page')
    for (const feature of data.features) {
      const { OBJECTID: oid, APN: apn } = feature?.attributes ?? {}
      if (!Number.isSafeInteger(oid) || oid <= last) throw Error('Invalid parcel ordering')
      if (ids && !ids.includes(apn)) throw Error('Unexpected verification parcel')
      stats.rows++
      last = oid
      if (typeof apn === 'string' && /^\d{9}$/.test(apn)) seen.set(apn, !seen.has(apn))
      else stats.invalid_apn++
    }
  }
  if (stats.rows !== count) throw Error('Incomplete parcel export')
  for (const page of pages) {
    const { features, ...layer } = JSON.parse(tools.readText(page))
    delete layer.exceededTransferLimit
    for (const [row, feature] of features.entries()) {
      const key = feature.attributes.APN
      if (!seen.has(key)) continue
      if (!seen.get(key)) {
        stats.duplicate_apn_rows++
        continue
      }
      await emit({
        record_key: key,
        parcel: { parcel_identifier: key },
        captures: [{
          name: 'parcel', type: 'json',
          json: { ...layer, features: [feature] },
          provenance: { from: page, row },
        }],
      })
      stats.records++
    }
  }
  if (!stats.records) throw Error('No unambiguous parcels')
  console.log(JSON.stringify(stats))
}
