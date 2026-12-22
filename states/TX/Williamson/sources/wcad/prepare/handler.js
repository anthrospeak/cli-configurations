// Williamson County, TX: three tables of the Williamson Central Appraisal District's open data
// (Socrata, data.wcad.org), read whole, a page at a time, in order of the account's quick reference id
// (R followed by six digits):
//   parcels   - "Parcels" (an3x-cnmw): site address and boundary.
//   sales     - "Sale - PropertyDataExport" (pvyy-mm8r): ownership transfer entries. Texas does not
//               disclose sale prices and the table has no price column.
//   certified - "Property - Certified" (ai3c-c9pf): the certified appraisal roll.
// Owner, previous-owner, business-name and postal (mailing) columns are never requested.
// Only SETS is specific to the county; the rest works for any Socrata table with a text key.
const SITE = 'https://data.wcad.org/resource/'
const KEY = /^R\d{6}$/
const SETS = [
  {
    name: 'parcels', table: 'an3x-cnmw', key: 'parcelid', order: 'parcelid,:id',
    fields: 'parcelid,propertyid,siteaddress,usecd,usedscrp,cnvyname,nghbrhdcd,assessedacres,geometry',
  },
  {
    name: 'sales', table: 'pvyy-mm8r', key: 'quickrefid', order: 'quickrefid,saledate DESC,:id',
    fields: ':id,recordtype,propertyid,quickrefid,propertynumber,saledate,deeddate,instrumentnumber,book,page,instrumenttype,otherref,deedtype',
  },
  {
    name: 'certified', table: 'ai3c-c9pf', key: 'quickrefid', order: 'quickrefid,:id',
    fields: 'quickrefid,propertyid,tax_year,propertytypekey,propertystatuscode,situsaddress,streetnumber,' +
      'city,state,zip,legaldescription,propertylegaltype,legallocationdesc,subblock,sublot,totalpropmktvalue,' +
      'totallandmktvalue,totalimpmktvalue,totalassessedvalue,totalagusevalue,datadate',
  },
]
const PAGE = 10000
const MAX_PAGES = 500
// The host's robots.txt asks for one second between requests.
const pause = () => new Promise((resolve) => setTimeout(resolve, 1100))

// Optional: params.verification_ids limits a supervised run to a few accounts.
function wanted(params) {
  const { verification_ids: ids, ...rest } = params ?? {}
  if (Object.keys(rest).length) throw Error('Unknown params: ' + Object.keys(rest).join(', '))
  if (ids === undefined) return null
  if (!Array.isArray(ids) || !ids.length || ids.length > 25 || new Set(ids).size !== ids.length ||
      !ids.every((id) => typeof id === 'string' && KEY.test(id)))
    throw Error('verification_ids must be 1 to 25 different quick reference ids')
  return ids
}

export async function fetch({ params, tools }) {
  const ids = wanted(params)
  let asked = false
  async function query(label, table, multiValueQueryString) {
    if (asked) await pause()
    asked = true
    const response = await tools.http.request({ method: 'GET', url: SITE + table + '.json', multiValueQueryString })
    if (response.status !== 200) throw Error(`${label}: HTTP ${response.status}`)
    const rows = response.json()
    if (!Array.isArray(rows)) throw Error(`${label}: the answer is not a list of rows`)
    return { response, rows }
  }

  for (const set of SETS) {
    const where = ids ? `${set.key} in (${ids.map((id) => `'${id}'`).join(',')})` : `${set.key} like 'R______'`
    const count = async () => Number((await query(set.name + ' count', set.table, { $select: ['count(*)'], $where: [where] })).rows[0]?.count)
    const expected = await count()
    if (!Number.isSafeInteger(expected) || (!ids && expected < 1)) throw Error(`${set.name}: the table reports no rows`)
    let rows = 0
    for (let page = 1; rows < expected; page++) {
      if (page > MAX_PAGES) throw Error(`${set.name}: more than ${MAX_PAGES} pages`)
      const { response, rows: got } = await query(`${set.name} page ${page}`, set.table, {
        $select: [set.fields], $where: [where], $order: [set.order], $limit: [String(PAGE)], $offset: [String(rows)],
      })
      if (!got.length) break
      rows += got.length
      await tools.capture.save(set.name + '-' + String(page).padStart(6, '0'), response)
      if (got.length < PAGE) break
    }
    // A table that changed while it was read is read again on the next attempt.
    if (rows !== expected || (await count()) !== expected)
      throw Error(`${set.name}: the table reported ${expected} rows and returned ${rows}, or changed meanwhile`)
  }
}
