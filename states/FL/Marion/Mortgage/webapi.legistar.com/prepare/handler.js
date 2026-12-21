function range(from, to, params) {
  if (
    Object.keys(params || {}).length ||
    ![from, to].every(
      (x) =>
        typeof x === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(x) &&
        new Date(x).toISOString().slice(0, 10) === x,
    ) ||
    from > to
  )
    throw Error('Expected inclusive calendar dates only')
  return new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
}
const root = 'https://webapi.legistar.com/v1/marionfl/matters'
async function get(tools, path, query) {
  const response = await tools.http.request({
    method: 'GET',
    url: root + path,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    },
    multiValueQueryString: query || {},
  })
  if (response.status !== 200) throw Error('Marion commission HTTP ' + response.status)
  return response
}
// Filter on legislative introduction day. Recording dates come solely from the scan.
export async function list({ from, to, params, tools }) {
  const end = range(from, to, params)
  const filter =
    "MatterIntroDate ge datetime'" +
    from +
    "T00:00:00' and MatterIntroDate lt datetime'" +
    end +
    "T00:00:00' and substringof('mortgage',MatterTitle)"
  const matters = (
    await get(tools, '', {
      $filter: [filter],
      $select: ['MatterId,MatterIntroDate,MatterTitle,MatterRestrictViewViaWeb'],
    })
  ).json()
  if (!Array.isArray(matters) || matters.length >= 1000)
    throw Error('Incomplete matter search, narrow date range')
  const rows = [],
    seen = new Set()
  for (const m of matters) {
    if (m.MatterRestrictViewViaWeb !== false) continue
    const day = m.MatterIntroDate?.slice(0, 10)
    if (
      !Number.isSafeInteger(m.MatterId) ||
      m.MatterId < 1 ||
      !day ||
      day < from ||
      day > to ||
      !/mortgage/i.test(m.MatterTitle)
    )
      throw Error('Unexpected commission matter')
    const matter_id = String(m.MatterId)
    const items = (await get(tools, '/' + matter_id + '/attachments')).json()
    if (!Array.isArray(items) || items.length >= 1000) throw Error('Incomplete attachment list')
    for (const a of items) {
      if (
        a.MatterAttachmentShowOnInternetPage !== true ||
        a.MatterAttachmentIsHyperlink !== false ||
        !/\.pdf$/i.test(a.MatterAttachmentFileName) ||
        !/\bmortgage\b/i.test(a.MatterAttachmentName) ||
        /modification|release|assumption|subordination|satisfaction|assignment|request|amendment|draft/i.test(
          a.MatterAttachmentName,
        )
      )
        continue
      if (
        !Number.isSafeInteger(a.MatterAttachmentId) ||
        a.MatterAttachmentId < 1 ||
        seen.has(a.MatterAttachmentId)
      )
        throw Error('Invalid or duplicated exhibit ID')
      seen.add(a.MatterAttachmentId)
      rows.push({ matter_id, request_identifier: String(a.MatterAttachmentId) })
    }
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  const { matter_id, request_identifier } = input
  if (
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !== 'matter_id,request_identifier' ||
    ![matter_id, request_identifier].every((x) => typeof x === 'string' && /^[1-9]\d{0,9}$/.test(x))
  )
    throw Error('Expected a listed matter and attachment ID only')
  const pdf = await get(tools, '/' + matter_id + '/attachments/' + request_identifier + '/file')
  if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Expected a recorded PDF exhibit')
  await tools.capture.save('record', pdf)
}
