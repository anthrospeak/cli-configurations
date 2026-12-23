const endpoint = 'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const fields = 'OBJECTID,PARCELNO,PARCEL_ID,CO_NO,ASMNT_YR,FILE_T,S_LEGAL,PHY_ADDR1,PHY_ADDR2,PHY_CITY,PHY_ZIPCD,ALT_KEY,NO_BULDNG,NO_RES_UNT,ACT_YR_BLT,EFF_YR_BLT,LND_VAL,JV,AV_NSD,TV_NSD,TV_SD,LND_SQFOOT,TWN,RNG,SEC,DOR_UC,STATE_PAR_,CENSUS_BK'
const columns = fields.split(',')

function read(capture, where, options, tools) {
  const { method, url, multiValueQueryString: query } = capture.request ?? {}
  const expected = { f: 'json', where, ...options }
  if (url !== endpoint || method !== 'GET' ||
      Object.keys(query ?? {}).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([k, v]) =>
        Array.isArray(query[k]) && query[k].length === 1 && query[k][0] === v))
    throw Error('Unexpected Lake parcel query')
  const data = JSON.parse(tools.readText(capture))
  if (!data || data.error) throw Error('FloridaGIO query failed')
  return data
}

function parcelId(row) {
  if (typeof row.PARCEL_ID !== 'string' || row.PARCEL_ID !== row.PARCELNO ||
      !/^\d{2}-\d{2}-\d{2}-[A-Z0-9]{4}-[A-Z0-9]{3}-[A-Z0-9]{5}$/.test(row.PARCEL_ID))
    return null
  return row.PARCEL_ID.replace(/-/g, '')
}

export async function assemble({ sources, params, tools, emit }) {
  const files = sources.gis_pages
  if (files?.length !== 1 || !(files[0].captures?.length > 2))
    throw Error('Expected one Lake export with a count and pages')
  const { verification_ids: ids, ...other } = params ?? {}
  if (Object.keys(other).length || (ids !== undefined && (!Array.isArray(ids) ||
      !ids.length || ids.length > 100 || new Set(ids).size !== ids.length ||
      !ids.every(k => typeof k === 'string' && /^\d{7}$/.test(k)))))
    throw Error('Expected a list of distinct alternate keys for verification')
  const selected = ids ? new Set(ids) : null
  const [first, catalog, ...pages] = files[0].captures
  const { count } = read(first, 'CO_NO = 45', { returnCountOnly: 'true' }, tools)
  if (first.name !== 'count' || !Number.isSafeInteger(count) || count < 1)
    throw Error('Missing Lake parcel count')
  const stats = { rows: 0, invalid_id: 0, duplicate_rows: 0, conflicting_rows: 0, withheld: 0, records: 0 }
  const counts = new Map()
  const { objectIds } = read(catalog, 'CO_NO = 45', { returnIdsOnly: 'true' }, tools)
  if (catalog.name !== 'ids' || !Array.isArray(objectIds) || objectIds.length !== count ||
      !objectIds.every(id => Number.isSafeInteger(id) && id > 0) || pages.length !== Math.ceil(count / 10000))
    throw Error('Incomplete Lake ID catalog or page set')
  objectIds.sort((a, b) => a - b)
  if (objectIds.some((id, i) => i && id === objectIds[i - 1])) throw Error('Duplicate object ID')
  // Count all features before selecting parcels, including across page boundaries.
  for (const [i, page] of pages.entries()) {
    if (page.name !== 'page-' + String(i + 1).padStart(6, '0'))
      throw Error('Missing or out-of-order Lake page')
    const start = i * 10000
    const end = Math.min(start + 10000, count)
    const where = 'CO_NO = 45 AND OBJECTID BETWEEN ' + objectIds[start] + ' AND ' + objectIds[end - 1]
    const data = read(page, where, {
      outFields: fields, orderByFields: 'OBJECTID ASC', resultType: 'standard',
      resultRecordCount: '10000', returnGeometry: 'false',
    }, tools)
    if (!Array.isArray(data.features) || data.features.length !== end - start ||
        data.exceededTransferLimit === true)
      throw Error('Invalid or truncated Lake page')
    for (const feature of data.features) {
      const a = feature?.attributes
      if (a?.CO_NO !== 45 || a.OBJECTID !== objectIds[stats.rows] ||
          Object.keys(a).length !== columns.length || !columns.every(k => Object.hasOwn(a, k)))
        throw Error('Wrong county, order or Lake field set')
      stats.rows++
      const id = parcelId(a)
      if (!id) stats.invalid_id++
      else counts.set(id, (counts.get(id) ?? 0) + 1)
    }
  }
  if (stats.rows !== count) throw Error('Incomplete Lake parcel export')
  // Multipart parcels have several polygon IDs. Hold only repeated keys and
  // keep the last feature only when every requested fact agrees.
  const repeated = new Map()
  for (const page of pages) {
    const { features } = JSON.parse(tools.readText(page))
    for (const [row, { attributes: a }] of features.entries()) {
      const id = parcelId(a)
      if (!id) continue
      const count = counts.get(id)
      if (count > 1) {
        const values = JSON.stringify(columns.slice(1).map(k => a[k]))
        const group = repeated.get(id) ?? { values, seen: 0, conflict: false }
        group.conflict ||= group.values !== values
        group.seen++
        repeated.set(id, group)
        if (group.seen < count) continue
        if (group.conflict) { stats.conflicting_rows += count; continue }
        stats.duplicate_rows += count - 1
      }
      if (/CONFIDENTIAL|REDACTED|WITHHELD|PROTECTED|EXEMPT/i.test([a.S_LEGAL, a.PHY_ADDR1, a.PHY_ADDR2, a.PHY_CITY].join(' '))) {
        stats.withheld++
        continue
      }
      if (selected && !selected.has(a.ALT_KEY)) continue
      await emit({
        record_key: id, parcel: { parcel_identifier: id },
        captures: [{ name: 'roll', type: 'json', json: a, provenance: { from: page, row } }],
      })
      stats.records++
    }
  }
  if (!stats.records) throw Error('No eligible Lake parcels')
  console.log(JSON.stringify(stats))
}
