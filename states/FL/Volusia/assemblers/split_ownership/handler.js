// Splits the pages of one bulk ArcGIS source into one record per parcel, offline.
// A duplicate ALT_ID is excluded even when its rows occur on different pages.
const SPLIT = {
  source: 'ownership_pages',
  key: 'ALT_ID',
  keyFormat: /^(?!0+$)\d{4}[A-Z0-9]{8}$/,
  capture: 'ownership',
}

export async function assemble({ sources, params, tools, emit }) {
  const inputs = sources[SPLIT.source]
  if (inputs?.length !== 1 || !inputs[0].captures?.length) throw Error('Expected one bulk download')
  const pages = inputs[0].captures
  const ids = params?.verification_ids
  if (
    Object.keys(params || {}).some((k) => k !== 'verification_ids') ||
    (ids !== undefined &&
      (!Array.isArray(ids) ||
        !ids.length ||
        ids.length > 25 ||
        new Set(ids).size !== ids.length ||
        !ids.every((id) => typeof id === 'string' && SPLIT.keyFormat.test(id))))
  )
    throw Error('Invalid ownership subset')
  const wanted = ids ? new Set(ids) : null
  const base = ids ? "ALT_ID IN ('" + ids.join("','") + "')" : '1=1'
  const read = (page) => {
    const data = JSON.parse(tools.readText(page))
    if (
      data.error ||
      data.spatialReference?.wkid !== 4326 ||
      !Array.isArray(data.features) ||
      !data.features.length
    )
      throw Error(`${page.name}: no features`)
    return data
  }

  // A parcel number on several rows has no single answer, so it is left out, as in a query for it.
  const seen = new Map()
  let last = -1
  let rows = 0
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]
    const query = page.request?.multiValueQueryString
    const expected = i === 0 ? base : (wanted ? '(' + base + ') AND ' : '') + 'OBJECTID > ' + last
    if (
      page.name !== 'page-' + String(i + 1).padStart(6, '0') ||
      page.request?.url !==
        'https://maps5.vcgov.org/arcgis/rest/services/Open_Data/Open_Data_3/FeatureServer/34/query' ||
      query?.where?.length !== 1 ||
      query.where[0] !== expected
    )
      throw Error('Unrelated or missing page')
    const data = read(page)
    if (i === pages.length - 1 && data.exceededTransferLimit === true)
      throw Error('Truncated ownership pages')
    for (const { attributes } of data.features) {
      if (!Number.isSafeInteger(attributes?.OBJECTID) || attributes.OBJECTID <= last)
        throw Error('Missing or unordered ownership feature')
      last = attributes.OBJECTID
      rows++
      const key = attributes?.[SPLIT.key]
      seen.set(key, (seen.get(key) ?? 0) + 1)
    }
  }
  const stats = { rows, records: 0, without_a_parcel_number: 0, repeated_parcel_number: 0 }
  for (const page of pages) {
    const { features, ...layer } = read(page)
    delete layer.exceededTransferLimit
    for (let row = 0; row < features.length; row++) {
      const key = features[row].attributes?.[SPLIT.key]
      if (typeof key !== 'string' || !SPLIT.keyFormat.test(key)) stats.without_a_parcel_number++
      else if (seen.get(key) > 1) stats.repeated_parcel_number++
      else if (wanted && !wanted.has(key))
        throw Error('A page holds a parcel that was not asked for')
      else {
        await emit({
          record_key: key,
          parcel: { parcel_identifier: key },
          captures: [
            {
              name: SPLIT.capture,
              type: 'json',
              json: { ...layer, features: [features[row]] },
              provenance: { from: page, row },
            },
          ],
        })
        stats.records++
      }
    }
  }
  if (wanted && stats.records !== wanted.size) throw Error('Incomplete verification subset')
  if (!stats.records) throw Error('No parcel could be split out')
  console.log(JSON.stringify(stats))
}
