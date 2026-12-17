// Winter Haven eSuite has no search-by-date filter. Filter the returned records by permit-number year.
const root = 'https://myinspections.mywinterhaven.com/eSuite.Permits/'
const search = root + 'AdvancedSearchPage/AdvancedSearch.aspx'
const detail = root + 'ContractorPermitDetailsPage/ContractorPermitDetails.aspx'

async function lookup(tools, { permit_type = '23', permit_number = '' }, all = false) {
  if (!/^\d+$/.test(permit_type)) throw Error('Expected a numeric eSuite permit type')
  const result = await tools.http.request({
    method: 'GET', url: search,
    multiValueQueryString: {
      permitNumber: [permit_number], permitType: [String(permit_type)], serviceAddress: [''],
    },
  })
  if (result.status !== 200) throw Error('Winter Haven search HTTP ' + result.status)
  let $ = tools.cheerio.load(result.text())
  const count = +$('[id$="lblPermitsFoundValue"]').text().trim()
  if (all && count > 10) {
    const prefix = 'ctl00$ctl00$Content$DefaultContent$'
    const form = {}
    for (const field of $('input[type="hidden"][name]').toArray()) {
      form[$(field).attr('name')] = $(field).attr('value') || ''
    }
    form.__EVENTTARGET = prefix + 'ddlNoOFRows'
    form.__EVENTARGUMENT = ''
    form[prefix + 'ddlNoOFRows'] = ''
    form[prefix + 'ddlPermitType'] = String(permit_type)
    form[prefix + 'txtPermitNumber'] = permit_number
    form[prefix + 'txtServiceAddress'] = ''
    const body = Object.entries(form).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
    const page = await tools.http.request({
      method: 'POST', url: result.url, body,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        Referer: result.url, Origin: 'https://myinspections.mywinterhaven.com',
      },
    })
    if (page.status !== 200) throw Error('Winter Haven pagination HTTP ' + page.status)
    $ = tools.cheerio.load(page.text())
  }
  const rows = new Map()
  for (const a of $('a[href*="ContractorPermitDetails.aspx?id="]').toArray()) {
    const id = /[?&]id=(\d+)/.exec($(a).attr('href'))?.[1]
    const number = $(a).text().trim()
    if (id && !rows.has(id) && number) rows.set(id, {
      request_identifier: id, permit_number: number, permit_type: String(permit_type),
    })
  }
  const total = $('[id$="lblPermitsFoundValue"]').text().trim()
  if (!/^\d+$/.test(total)) throw Error('Missing permit search count')
  return { rows: [...rows.values()], portal_total: +total, truncated: +total > rows.size }
}

// The results table has no issue/completion date. Filter only by the
// printed permit-number year and require complete calendar years.
export async function list({ from, to, params, tools }) {
  if (!from.endsWith('-01-01') || !to.endsWith('-12-31')) throw Error('Use full permit-number years')
  if (Object.keys(params ?? {}).length) throw Error('Only permit years are supported')
  const results = await lookup(tools, {}, true)
  results.rows = results.rows.filter(row => {
    const year = /^(\d{4})-/.exec(row.permit_number)?.[1]
    return year && from.slice(0, 4) <= year && year <= to.slice(0, 4)
  })
  return results
}

export async function fetch({ params, input, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  const id = input.request_identifier
  if (Object.keys(input).some(k => !['request_identifier','permit_number','permit_type'].includes(k)) ||
      input.permit_type !== '23' || typeof input.permit_number !== 'string')
    throw Error('Use an unmodified permit list row')
  if (typeof id !== 'string' || !/^\d+$/.test(id) || !input.permit_number) throw Error('Use a Winter Haven list row')
  // eSuite requires a search in the current session before detail access.
  const results = await lookup(tools, input)
  if (!results.rows.some(r => r.request_identifier === id && r.permit_number === input.permit_number)) {
    throw Error('Permit number and portal ID do not match')
  }
  const page = await tools.http.request({ method: 'GET', url: detail, multiValueQueryString: { id: [id] } })
  if (page.status !== 200) throw Error('Winter Haven detail HTTP ' + page.status)
  const $ = tools.cheerio.load(page.text())
  if ($('[id$="UxPermitId"]').attr('value') !== id ||
      $('[id$="lblPermitNumberValue"]').text().trim() !== input.permit_number) throw Error('Mismatched permit')
  await tools.capture.save('permit', page)
}
