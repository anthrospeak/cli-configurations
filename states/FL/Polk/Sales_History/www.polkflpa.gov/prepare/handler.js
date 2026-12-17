// Polk Property Appraiser. The same parcel report includes values, final taxes and sales.
function parcelId(row) {
  const id = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier
  if (typeof id !== 'string' || !/^\d{18}$/.test(id)) throw Error('Expected an 18-digit Polk parcel string')
  if (row.county && !/^Polk( County)?$/i.test(row.county)) throw Error('Wrong county')
  return id
}

export function list({ params }) {
  const rows = params?.rows ?? params?.parcel_ids?.map(parcel_id => ({ parcel_id }))
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids')
  return rows.map(row => ({ ...row, request_identifier: parcelId(row) }))
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const url = 'https://www.polkflpa.gov/CamaDisplay.aspx'
  const query = { OutputMode: ['Display'], SearchType: ['RealEstate'], ParcelID: [id] }
  const get = () => tools.http.request({ method: 'GET', url, multiValueQueryString: query })
  let response = await get()
  if (response.status === 302) {
    // First visit sets a session cookie and redirects to the same report.
    query.cookie_test = ['true']
    response = await get()
  }
  if (response.status !== 200) throw Error('Appraiser HTTP ' + response.status)
  const match = /Parcel Details:\s*([\d-]+)/i.exec(response.text())
  if (match?.[1].replace(/-/g, '') !== id) throw Error('Parcel report missing or mismatched')
  await tools.capture.save('report', response)
  // The parcel report usually prints MM/YYYY. Join its exact OR book/page to the recorded deed.
  if (!tools.page) return
  const $ = tools.cheerio.load(response.text())
  const first = $('#saleHist tr').toArray().map(row =>
    $(row).children('td').toArray().map(cell => $(cell).text().trim()))
    .find(c => c.length === 6 && /^\d{2}\/\d{4}$/.test(c[1]) && /^\$[\d,]+(?:\.\d+)?$/.test(c[5]))
  const ref = /^(\d+)\/(\d+)$/.exec(first?.[0])
  if (!ref) throw Error('No priced transfer with a recorded book and page')
  const { response: deed, rows } = await searchClerk(tools, {
    BookType: 'O', Book: String(+ref[1]), Page: String(+ref[2]),
  })
  if (!rows.length || rows.some(row => +row.book !== +ref[1] || +row.page !== +ref[2] ||
      row.doc_id !== rows[0].doc_id || row.doc_type !== 'DEED')) {
    throw Error('Clerk did not return a single matching deed')
  }
  await tools.capture.save('deed', deed)
}

const clerk = 'https://apps.polkcountyclerk.net/browserviewor/'

// BrowserView requires the clerk's own public form encoder. Use the attached session.
async function clerkRequest(tools, endpoint, fields) {
  const { page } = tools
  if (!page) throw Error('Attach a browser to access Polk Official Records')
  if (!page.url().startsWith(clerk)) await page.goto(clerk)
  if (!page.url().startsWith(clerk)) throw Error('Expected the Polk BrowserView search page')
  const json = await page.evaluate(async fields => {
    for (let i = 0; i < 40; i++) {
      if (document.querySelector('.g-recaptcha, .h-captcha, .cf-turnstile') ||
          /verify you are human|access denied/i.test(document.body.innerText)) return null
      const service = window.angular?.element(document.body).injector()?.get('documentService')
      if (service?.Globals?.encryptData === true) {
        const query = { MaxRows: 0, RowsPerPage: 0, StartRow: 0 }
        for (const [name, value] of Object.entries(fields)) {
          query[name] = name === 'BookType' ? value : service.Encrypt(value)
          if (!query[name]) return null
        }
        return query
      }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    return null
  }, fields)
  if (!json) throw Error('Review the Polk Official Records search page in the attached browser')
  const response = await page.fetch(clerk + 'api/' + endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json;charset=UTF-8' }, body: JSON.stringify(json),
  })
  if (response.status !== 200) throw Error('Clerk index HTTP ' + response.status)
  return response
}

async function searchClerk(tools, fields) {
  const response = await clerkRequest(tools, 'search', fields)
  const rows = response.json()
  if (!Array.isArray(rows) || (rows.length && +rows[0]._total_rows !== rows.length)) {
    throw Error('Incomplete clerk response. Narrow the search.')
  }
  return { response, rows }
}
