// Sacramento Clerk/Recorder public index. Records are indexed by instrument, not APN.
const site = 'https://recordersdocumentindex.saccounty.gov/'
const api = site + 'SearchService/api/'
const types = { '230': 'DEED OF TRUST', '229': 'CONSTRUCTION DEED OF TRUST', '236': 'MORTGAGE' }

async function searchClient(tools) {
  // The public site's anonymous session is short-lived. Only save the search response.
  const init = await tools.http.request({
    url: api + 'SearchConfiguration?unique=' + Date.now(),
    headers: { Referer: site },
  })
  if (init.status !== 200) throw Error('Recorder configuration HTTP ' + init.status)
  const session = init.json()?.HandShakeSecurity
  if (!session?.EncryptedKey || !session.Password) throw Error('Recorder public session unavailable')

  return async (filters) => {
    const params = {
      DocumentClass: 'OfficialRecords', ProfileID: 'Public', IsBasicSearch: 'false',
      NameTypeID: '0', StartRow: '0', Rows: '200', ...filters,
    }
    const response = await tools.http.request({
      url: api + 'Search/GetSearchResults',
      multiValueQueryString: Object.fromEntries(Object.entries(params).map(([key, value]) => [key, [value]])),
      headers: { Referer: site, EncryptedKey: session.EncryptedKey, Password: session.Password },
    })
    if (response.status !== 200) throw Error('Recorder search HTTP ' + response.status)
    const result = response.json()
    const total = Number(result?.ResultCount ?? NaN)
    const records = result?.SearchResults ?? []
    if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(records) || (total && !records.length)) {
      throw Error('Invalid recorder search result')
    }
    return { response, total, records }
  }
}

function date(iso) {
  const [year, month, day] = iso.split('-')
  return [month, day, year].join('/')
}

function instruments(row) {
  return row.FilingCode.split(/<br\s*\/?>/i).map(s => s.trim().toUpperCase())
}

export async function list({ from, to, tools }) {
  const search = await searchClient(tools)
  const rows = new Map()
  for (const [code, type] of Object.entries(types)) {
    let offset = 0
    const seen = new Set()
    for (;;) {
      const { total, records } = await search({
        FilingCode: code, MinRecordedDate: date(from), MaxRecordedDate: date(to), StartRow: String(offset),
      })
      for (const row of records) {
        const id = String(row.PrimaryDocNumber)
        const [month, day, year] = row.DocumentDate.split('/')
        const recorded = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-')
        if (!/^\d+$/.test(id) || seen.has(id) || !instruments(row).includes(type) || recorded < from || recorded > to) {
          throw Error('Unexpected or duplicate recorder result')
        }
        seen.add(id)
        rows.set(id, { request_identifier: id, recording_date: recorded })
      }
      offset += records.length
      if (offset === total) break
      if (offset > total || !records.length) throw Error('Incomplete recorder page')
    }
  }
  return { rows: [...rows.values()], listed_count: rows.size }
}

export async function fetch({ input, tools }) {
  const id = input.instrument_number ?? input.request_identifier
  if (typeof id !== 'string' || !/^\d+$/.test(id)) throw Error('Expected a recorder instrument number from list')
  const search = await searchClient(tools)
  const { total, records, response } = await search({ DocNumberFrom: id, DocNumberTo: id })
  if (total !== 1 || records.length !== 1 || String(records[0].PrimaryDocNumber) !== id ||
      !instruments(records[0]).some(type => Object.values(types).includes(type))) {
    throw Error('Expected one matching Sacramento mortgage instrument')
  }
  await tools.capture.save('instrument', response)
}
