// Splits the pages of the bulk download into one record per account, offline. Each of the three tables
// arrives in order of the account's quick reference id, so they are read side by side, a page at a time.
// A record holds what the tables say about one account:
//   'parcel'    - its one row in "Parcels", when the table has exactly one
//   'sales'     - its rows in the transfer table, in the order asked for (newest sale first)
//   'certified' - its one row on the certified roll, when the roll has exactly one
// A table that says nothing, or two things, about an account leaves that part out; the transform that
// needs it then refuses the record, and the others still work. Nothing is matched by anything but the
// exact id, and nothing is made up.
const SOURCE = 'wcad'
const KEY = /^R\d{6}$/
const SETS = [
  { name: 'parcels', key: 'parcelid', capture: 'parcel', single: true },
  { name: 'sales', key: 'quickrefid', capture: 'sales', single: false },
  { name: 'certified', key: 'quickrefid', capture: 'certified', single: true },
]

export async function assemble({ sources, params, tools, emit }) {
  const inputs = sources[SOURCE]
  if (inputs?.length !== 1 || !inputs[0].captures?.length) throw Error('Expected one bulk download')
  const wanted = params?.verification_ids ? new Set(params.verification_ids) : null
  const stats = { records: 0, without_an_account_id: 0, two_parcel_rows: 0, two_certified_rows: 0, only_in_sales: 0 }

  // One table's rows, a page in memory at a time: the next account's id, and its rows.
  function reader(set) {
    const pages = inputs[0].captures.filter((c) => c.name.startsWith(set.name + '-')).sort((a, b) => (a.name < b.name ? -1 : 1))
    let page = -1, rows = [], at = 0, last = ''
    const load = () => {
      while (at >= rows.length) {
        if (++page >= pages.length) return false
        rows = JSON.parse(tools.readText(pages[page]))
        if (!Array.isArray(rows) || !rows.length) throw Error(`${pages[page].name}: no rows`)
        at = 0
      }
      return true
    }
    const peek = () => {
      for (;;) {
        if (!load()) return null
        const key = rows[at]?.[set.key]
        if (typeof key === 'string' && KEY.test(key)) {
          if (key < last) throw Error(`${pages[page].name}: rows are out of order`)
          return key
        }
        stats.without_an_account_id++
        at++
      }
    }
    return {
      peek,
      take(key) {
        const found = []
        while (peek() === key) { found.push({ row: rows[at], from: pages[page], index: at }); at++ }
        last = key
        return found
      },
    }
  }

  const tables = SETS.map((set) => ({ set, read: reader(set) }))
  for (;;) {
    const heads = tables.map((t) => t.read.peek()).filter((k) => k !== null)
    if (!heads.length) break
    const key = heads.reduce((a, b) => (a < b ? a : b))
    const captures = []
    let skip = false
    for (const { set, read } of tables) {
      const found = read.take(key)
      if (!found.length) continue
      if (set.single && found.length > 1) {
        if (set.name === 'parcels') { stats.two_parcel_rows++; skip = true } else stats.two_certified_rows++
        continue
      }
      captures.push({
        name: set.capture, type: 'json', json: found.map((f) => f.row),
        provenance: { from: found[0].from, row: found[0].index },
      })
    }
    if (skip) continue
    if (!captures.some((c) => c.name !== 'sales')) { stats.only_in_sales++; continue }
    if (wanted && !wanted.has(key)) throw Error('A page holds an account that was not asked for')
    await emit({ record_key: key, parcel: { parcel_identifier: key }, captures })
    stats.records++
  }
  if (!stats.records) throw Error('No account could be split out')
  console.log(JSON.stringify(stats))
}
