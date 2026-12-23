// Split both GIS layers by the exact Polk parcel identifier. A sales history
// can cross page boundaries. Keep each portion linked to its actual request.
// A running miner can keep its completed direct records. Freeze this map
// once at cutover. Each 12-digit prefix has sorted 6-digit suffixes, each
// followed by the groups already present (County 1, Tax 2, Sales History 4).
// IDs stay strings. Never mark an unfinished, rejected or skipped group.
function retainedGroups(value) {
  const retained = new Map()
  if (value === undefined) return retained
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length)
    throw Error('Expected retained Polk parcel prefixes')
  for (const [prefix, rows] of Object.entries(value)) {
    if (!/^\d{12}$/.test(prefix) || typeof rows !== 'string' || !rows.length || rows.length % 7)
      throw Error('Invalid retained Polk prefix or rows')
    let previous = ''
    for (let i = 0; i < rows.length; i += 7) {
      const suffix = rows.slice(i, i + 6)
      const mask = rows[i + 6]
      if (!/^\d{6}$/.test(suffix) || suffix <= previous || !/^[1-7]$/.test(mask) || /^0+$/.test(prefix + suffix))
        throw Error('Invalid or unordered retained Polk parcel')
      retained.set(prefix + suffix, Number(mask))
      previous = suffix
    }
  }
  return retained
}

export async function assemble({ sources, params, tools, emit }) {
  const retained = retainedGroups(params?.retained_parcels)
  const inputs = sources.gis_pages
  const pages = inputs?.[0]?.captures
  if (inputs?.length !== 1 || !pages?.length) throw Error('Expected one Polk GIS archive')
  const ids = params?.verification_ids
  const stats = { records: 0, ambiguous: 0, invalid: 0, unmatched_sales: 0 }
  const store = tools.createSpillStore({ buckets: ids ? 4 : 256 })
  try {
    for (const [name, layer, oid, key] of [['parcel', 0, 'OBJECTID', 'PARCELID'], ['sales', 3, 'rowid', 'PARCEL_ID']]) {
      const count = pages.find(c => c.name === name + '-count')
      const expected = JSON.parse(tools.readText(count)).count
      const where = ids ? key + ' IN (' + ids.map(id => "'" + id + "'").join(',') + ')' : '1=1'
      const check = (capture, clause) => {
        const query = capture.request?.multiValueQueryString
        const field = 'https://gissrvr/arcgis/rest/services/WebSite/WebSiteQueryNew/MapServer/' + layer + '/query?f'
        if (capture.request?.method !== 'GET' || capture.request.url !== 'https://map.polkflpa.gov/proxy.ashx' ||
            query?.[field]?.[0] !== 'json' || query.where?.length !== 1 || query.where[0] !== clause)
          throw Error('Invalid Polk GIS request for ' + capture.name)
      }
      check(count, where)
      if (!Number.isSafeInteger(expected) || expected < 0 || count.request.multiValueQueryString.returnCountOnly?.[0] !== 'true')
        throw Error('Invalid GIS count')
      let last = -1, rows = 0, page = 0
      for (const [index, capture] of pages.entries()) {
        if (!capture.name.startsWith(name + '-') || capture === count) continue
        check(capture, page ? '(' + where + ') AND ' + oid + ' > ' + last : where)
        const data = JSON.parse(tools.readText(capture))
        if (capture.name !== name + '-' + String(++page).padStart(6, '0') ||
            data.error || !Array.isArray(data.features) || !data.features.length)
          throw Error('Invalid or missing ' + name + ' page')
        for (const [row, { attributes }] of data.features.entries()) {
          const id = attributes?.[key]
          if (!Number.isSafeInteger(attributes?.[oid]) || attributes[oid] <= last || (ids && !ids.includes(id)))
            throw Error('Unexpected or unordered ' + name + ' feature')
          last = attributes[oid]
          rows++
          if (typeof id !== 'string' || !/^(?!0+$)\d{18}$/.test(id)) { stats.invalid++; continue }
          store.put(id, { index, row, attributes })
        }
        if (rows > expected || (rows === expected && data.exceededTransferLimit)) throw Error('Inconsistent GIS count')
      }
      if (rows !== expected) throw Error('Incomplete ' + name + ' layer')
      stats[name] = rows
    }

    for (let b = 0; b < store.bucketCount; b++) {
      const groups = new Map()
      for (const { key, value } of store.readBucket(b)) {
        if (!groups.has(key)) groups.set(key, { parcels: [], sales: new Map() })
        const { parcels, sales } = groups.get(key)
        if (value.attributes.PARCELID === key) parcels.push(value)
        else {
          if (!sales.has(value.index)) sales.set(value.index, [])
          sales.get(value.index).push(value)
        }
      }
      for (const [id, { parcels, sales }] of groups) {
        if (parcels.length !== 1) {
          if (parcels.length) stats.ambiguous++
          for (const rows of sales.values()) stats.unmatched_sales += rows.length
          continue
        }
        const mask = retained.get(id) || 0
        if (mask === 7) continue
        const parcel = parcels[0]
        const captures = [{
          name: 'parcel', type: 'json', json: { features: [{ attributes: parcel.attributes }] },
          provenance: { from: pages[parcel.index], row: parcel.row },
        }]
        if (!sales.size) sales.set(pages.findIndex(c => c.name === 'sales-count'), [])
        for (const [index, rows] of sales) {
          captures.push({
            name: captures.length === 1 ? 'sales' : 'sales_' + captures.length,
            type: 'json', json: { features: rows.map(({ attributes }) => ({ attributes })) },
            provenance: { from: pages[index], selector: 'PARCEL_ID=' + id },
          })
        }
        const recordKey = mask ? id + ':retained:' + mask : id
        await emit({ record_key: recordKey, parcel: { parcel_identifier: id }, captures })
        stats.records++
      }
    }
    if (!stats.records || (ids && stats.records !== ids.filter(id => retained.get(id) !== 7).length)) throw Error('Expected unique Polk parcels')
    console.log(JSON.stringify(stats))
  } finally { store.close() }
}
