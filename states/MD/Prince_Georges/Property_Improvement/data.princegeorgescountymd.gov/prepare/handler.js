const url = 'https://data.princegeorgescountymd.gov/resource/245r-4wz8.json'
const cases = [
  'Building Addition',
  'Building Alteration',
  'Building New Construction',
  'Raze Permit',
  'Electrical Charging Station',
  'Site Road Driveway Permit',
  'Site Road Infill Permit',
  'Site Road Major Permit',
  'Site Road Minor Permit',
  'Sign Permit Application',
]

function iso(date) {
  const s = String(date).replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
  if (
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid permit date')
  return s
}

function check(row) {
  if (
    typeof row.row_id !== 'string' ||
    !/^row-[a-z0-9._~-]+$/i.test(row.row_id) ||
    typeof row.permit_number !== 'string' ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(row.permit_number) ||
    !/^\d\d\/\d\d\/\d{4}$/.test(row.permit_issued_date) ||
    !cases.includes(row.case_type)
  )
    throw Error('Invalid issued permit identity or scope')
  const date = iso(row.permit_issued_date)
  if (date < '2023-05-01' || date > new Date().toISOString().slice(0, 10))
    throw Error('Out-of-scope issue date')
  return date
}

function query(id, number, date) {
  return {
    $select: ['*,:id as row_id'],
    $where: [":id='" + id + "'"],
    permit_number: [number],
    permit_issued_date: [date],
  }
}

function permit(rows, q) {
  if (!Array.isArray(rows) || rows.length !== 1) throw Error('Expected one DPIE permit')
  const row = rows[0]
  check(row)
  const expected = query(row.row_id, row.permit_number, row.permit_issued_date)
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]))
  )
    throw Error('DPIE permit does not match request')
  return row
}

async function get(tools, multiValueQueryString) {
  const response = await tools.http.request({ method: 'GET', url, multiValueQueryString })
  if (response.status !== 200) throw Error('DPIE HTTP ' + response.status)
  return response
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || iso(from) !== from || iso(to) !== to || from > to)
    throw Error('Expected an inclusive calendar range only')
  // DPIE publishes MM/DD/YYYY as text. Exact dates avoid lexical range errors.
  const result = []
  const seen = new Set()
  let cursor = Date.parse(from)
  while (cursor <= Date.parse(to)) {
    const days = []
    while (days.length < 31 && cursor <= Date.parse(to)) {
      const day = new Date(cursor).toISOString().slice(0, 10)
      days.push(day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4))
      cursor += 86400000
    }
    const reply = await get(tools, {
      $select: [':id as row_id,permit_number,permit_issued_date,case_type'],
      $where: [
        "permit_issued_date in ('" +
          days.join("','") +
          "') AND case_type in ('" +
          cases.join("','") +
          "')",
      ],
      $order: ['permit_issued_date,permit_number,:id'],
      $limit: ['50000'],
    })
    const rows = reply.json()
    if (!Array.isArray(rows) || rows.length >= 50000) throw Error('Incomplete DPIE permit list')
    for (const r of rows) {
      check(r)
      if (!days.includes(r.permit_issued_date) || seen.has(r.row_id))
        throw Error('Duplicate row or unexpected issue date')
      seen.add(r.row_id)
      result.push({
        request_identifier: r.row_id,
        permit_number: r.permit_number,
        permit_issued_date: r.permit_issued_date,
      })
    }
  }
  return result
}

export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).sort().join() !== 'permit_issued_date,permit_number,request_identifier'
  )
    throw Error('Expected only a listed DPIE permit')
  const { request_identifier: id, permit_number: number, permit_issued_date: date } = input
  if (
    typeof id !== 'string' ||
    !/^row-[a-z0-9._~-]+$/i.test(id) ||
    typeof number !== 'string' ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(number) ||
    typeof date !== 'string' ||
    !/^\d\d\/\d\d\/\d{4}$/.test(date)
  )
    throw Error('Malformed listed permit')
  iso(date)
  const q = query(id, number, date)
  const reply = await get(tools, q)
  permit(reply.json(), q)
  await tools.capture.save('permit', reply)
}
