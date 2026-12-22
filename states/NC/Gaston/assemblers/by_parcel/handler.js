// Splits the pages of one bulk ArcGIS source into one record per parcel, offline.
// Only SPLIT is specific to the county; copy this file with another SPLIT to add a county.
const SPLIT = {
  source: 'gis',
  key: 'PIN',
  keyFormat: /^\d{4}-\d{2}-\d{4}$/,
  capture: 'parcel',
}

export async function assemble({ sources, params, tools, emit }) {
  const inputs = sources[SPLIT.source]
  if (inputs?.length !== 1 || !inputs[0].captures?.length) throw Error('Expected one bulk download')
  const pages = inputs[0].captures
  const wanted = params?.verification_ids ? new Set(params.verification_ids) : null
  const read = (page) => {
    const data = JSON.parse(tools.readText(page))
    if (!Array.isArray(data.features) || !data.features.length)
      throw Error(`${page.name}: no features`)
    return data
  }

  // A parcel number on several rows has no single answer, so it is left out, as in a query for it.
  const seen = new Map()
  let rows = 0
  for (const page of pages)
    for (const { attributes } of read(page).features) {
      rows++
      const key = attributes?.[SPLIT.key]
      seen.set(key, (seen.get(key) ?? 0) + 1)
    }

  const stats = { rows, records: 0, without_a_parcel_number: 0, repeated_parcel_number: 0 }
  for (const page of pages) {
    const { features, ...layer } = read(page)
    delete layer.exceededTransferLimit
    for (let row = 0; row < features.length; row++) {
      const key = features[row].attributes?.[SPLIT.key]
      if (typeof key !== 'string' || !SPLIT.keyFormat.test(key)) stats.without_a_parcel_number++
      else if (seen.get(key) > 1) stats.repeated_parcel_number++
      else if (wanted && !wanted.has(key)) throw Error('A page holds a parcel that was not asked for')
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
  if (!stats.records) throw Error('No parcel could be split out')
  console.log(JSON.stringify(stats))
}
