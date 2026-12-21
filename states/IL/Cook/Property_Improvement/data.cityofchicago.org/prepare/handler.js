const url = 'https://data.cityofchicago.org/resource/ydr8-5enu.json'
function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function identity(id, permit, day) {
  if (
    ![id, permit].every(
      (x) =>
        typeof x === 'string' && /^[A-Z0-9-]{1,40}$/.test(x) && /\d/.test(x),
    ) ||
    !validDate(day)
  )
    throw Error('Invalid permit identifiers or issue date')
  return { request_identifier: id, permit_: permit, issue_date: day }
}
function check(rows, id, permit, day) {
  identity(id, permit, day)
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    rows[0].id !== id ||
    rows[0].permit_ !== permit ||
    rows[0].issue_date !== day + 'T00:00:00.000'
  )
    throw Error('Missing or conflicting Chicago permit')
  return rows[0]
}

export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !validDate(from) ||
    !validDate(to) ||
    from > to
  )
    throw Error('Use only an inclusive issue date range')
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const result = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      $select: ['id,permit_,issue_date'],
      $where: [
        "issue_date >= '" +
          from +
          "T00:00:00' AND issue_date < '" +
          end +
          "T00:00:00'",
      ],
      $order: ['issue_date,id'],
      $limit: ['10001'],
    },
  })
  if (result.status !== 200) throw Error('Chicago list HTTP ' + result.status)
  const rows = result.json()
  if (!Array.isArray(rows) || rows.length > 10000)
    throw Error('Invalid permit list or too many records, narrow date interval')
  const seen = new Set()
  return rows.map((row) => {
    const day = row.issue_date?.slice(0, 10)
    if (
      row.issue_date !== day + 'T00:00:00.000' ||
      day < from ||
      day > to ||
      seen.has(row.id)
    )
      throw Error('Unexpected or duplicate Chicago listing')
    seen.add(row.id)
    return identity(row.id, row.permit_, day)
  })
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !== 'issue_date,permit_,request_identifier'
  )
    throw Error('Expected only an unchanged Chicago permit list entry')
  const { request_identifier: id, permit_: permit, issue_date: day } = input
  identity(id, permit, day)
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      id: [id],
      permit_: [permit],
      issue_date: [day + 'T00:00:00.000'],
    },
  })
  if (response.status !== 200)
    throw Error('Chicago permit HTTP ' + response.status)
  check(response.json(), id, permit, day)
  await tools.capture.save('permit', response)
}
