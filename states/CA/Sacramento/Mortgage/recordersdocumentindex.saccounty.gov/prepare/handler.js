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

export async function list({ from, to, params, tools }) {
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
  // The recorder does not publish collateral. A notice index keyed by
  // instrument lets list emit only rows that can produce an address.
  if (!params?.notices) return {
    rows: [...rows.values()], listed_count: rows.size,
    gaps: ['Instrument discovery only. Provide notices keyed by instrument for parcel matching.'],
  }
  const matched = []
  for (const [id, row] of rows) {
    const evidence = params.notices[id]
    if (!evidence) continue
    noticePage(evidence.parcel_id, evidence.notice_url)
    matched.push({ ...row, parcel_id: evidence.parcel_id, notice_url: evidence.notice_url })
  }
  return { rows: matched, listed_count: matched.length, portal_total: rows.size }
}

function noticePage(apn, url) {
  const notice = /^https:\/\/www\.dailyrecorder\.news\/LegalNotices\/SAC-\d{4}-\d{2}-\d{2}\.pdf#page=([1-9]\d?)$/.exec(url)
  if (typeof apn !== 'string' || !/^\d{14}$/.test(apn) || !notice)
    throw Error('Supply the 14-digit parcel_id and Daily Recorder notice_url with #page=N')
  return notice[1]
}

export async function fetch({ input, params, tools }) {
  const id = input.instrument_number ?? input.request_identifier
  if (typeof id !== 'string' || !/^\d+$/.test(id)) throw Error('Expected a recorder instrument number from list')
  // Date listings identify instruments only. A parcel match also needs the
  // public trustee notice that identifies both the APN and the original deed.
  const evidence = params?.notices?.[id]
  const apn = input.parcel_id ?? input.parcel?.parcel_identifier ?? evidence?.parcel_id
  const url = input.notice_url ?? evidence?.notice_url
  const page = apn == null && url == null ? null : noticePage(apn, url)
  const search = await searchClient(tools)
  const { total, records, response } = await search({ DocNumberFrom: id, DocNumberTo: id })
  if (total !== 1 || records.length !== 1 || String(records[0].PrimaryDocNumber) !== id ||
      !instruments(records[0]).some(type => Object.values(types).includes(type))) {
    throw Error('Expected one matching Sacramento mortgage instrument')
  }
  // Preserve index-only fetches for research. The transform always requires
  // the corroborating captures and never emits a county-only address.
  await tools.capture.save('instrument', response)
  if (!page) return
  const parcel = await tools.http.get('https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/public/' + apn)
  if (parcel.status !== 200 || parcel.json()?.APN !== apn) throw Error('Assessor APN mismatch')
  const pdf = await tools.http.get(url.split('#')[0])
  if (pdf.status !== 200 || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing Daily Recorder notice PDF')
  await tools.capture.save('parcel', parcel)
  await tools.capture.save('notice-' + page, pdf)
}
