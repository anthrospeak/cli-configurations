const host = 'https://iswdataclient.azurewebsites.net'
const detail = host + '/webProperty.aspx'
const bills = host + '/webPropertyTaxes.aspx'
const valid = id => typeof id === 'string' && /^[1-9]\d{0,8}$/.test(id)
const key = id => 'R' + id.padStart(9, '0')
const query = id => ({ dbkey: ['HOODCAD'], id: [key(id)] })
const clean = value => value.replace(/\s+/g, ' ').trim()
const upper = value => clean(value).toUpperCase()
const bad = /\b(?:NO NAME|REDACTED|TEST|ADDRESS|UNNAMED|UNASSIGNED|NOT ASSIGNED|NO SITUS|VACANT|UNKNOWN|UNK|NONE|NA|N A|TBD|T B D|MISSING|MULTIPLE|VARIOUS|PENDING|NULL|CONFIDENTIAL|UNAVAILABLE)\b|^X+$/
const pdfPath = /^\/temp\/doc\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.pdf$/i

function identify($, raw, id) {
  const value = selector => {
    const nodes = $(selector)
    if (nodes.length !== 1) throw Error('Missing or ambiguous ' + selector)
    return clean(nodes.text())
  }
  if (!valid(id) || !raw.includes('HOOD CENTRAL APPRAISAL DISTRICT') ||
      /sessionid=|__RequestVerificationToken|access_token|captcha|csrf|<input[^>]*password/i.test(raw) ||
      value('#ucidentification_webprop_id') !== key(id) ||
      [...raw.matchAll(/[?&](?:amp;)?id=(R\d+)/gi)].some(m => m[1] !== key(id)))
    throw Error('Wrong or unavailable Hood CAD account')
  const geo = value('#ucidentification_webprop_geoid')
  if (!/^[A-Z0-9.-]+$/.test(geo) || !/[1-9]/.test(geo)) throw Error('Missing geographic ID')
  return { geo, value }
}

function site($, raw, id) {
  const { geo, value } = identify($, raw, id)
  const situs = /^SITUS: ([A-Z0-9][A-Z0-9 .'-]+) ([1-9]\d{0,5}[A-Z]?)$/.exec(upper(value('#webprop_situs')))
  const legal = value('#webprop_desc').replace(/^Legal:\s*/, '')
  if (!situs || !/[A-Z]/.test(situs[1]) || bad.test(situs[1]) ||
      /\b(?:APT|UNIT|SUITE|BLDG|STE|P\.?O\.? BOX|LOT|[NS][EW]?|[EW])\b/.test(situs[1]) ||
      /\b(?:CONDO(?:S|MINIUMS?)?|APT|SUITE)\b/i.test(legal))
    throw Error('Missing or ambiguous Hood property street or unit')
  return { geo, value, legal, street: situs[1], number: situs[2] }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || !Object.hasOwn(input, 'parcel_id') ||
      Object.keys(input).length !== 1 || !valid(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Only parcel_id as a decimal string is accepted')
  const id = input.parcel_id
  const request = async opts => {
    const response = await tools.http.request(opts)
    if (response.status !== 200) throw Error('Hood CAD HTTP ' + response.status)
    return response
  }
  const q = query(id)
  const response = await request({ method: 'GET', url: detail, multiValueQueryString: q })
  const $ = tools.cheerio.load(response.text())
  const record = site($, response.text(), id)
  await tools.capture.save('appraisal', response)
  // Only use the linked tax statement for situs when there is no
  // appraisal notice action. A contradictory notice is never replaced.
  const notice = $('#linkBtnNotice').length > 0
  async function download(form, page, action) {
    if (form('#' + action).length !== 1 || !form('#' + action).attr('href')?.includes(action))
      throw Error('No unique document action')
    const fields = form('input[type="hidden"]').toArray().map(el => [form(el).attr('name'), form(el).attr('value') || ''])
      .filter(([k]) => ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__PREVIOUSPAGE', '__EVENTVALIDATION', 'hfPropArray', 'hfwebprop_id'].includes(k))
    fields.push(['__EVENTTARGET', action], ['__EVENTARGUMENT', ''])
    const body = fields.map(([k,v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
    await new Promise(resolve => setTimeout(resolve, 1200))
    const redirect = await tools.http.request({ method: 'POST', url: page, multiValueQueryString: q,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
    const path = redirect.headers.location
    if (redirect.status !== 302 || !pdfPath.test(path)) throw Error('Document unavailable, HTTP ' + redirect.status)
    await new Promise(resolve => setTimeout(resolve, 1200))
    const pdf = await request({ method: 'GET', url: host + path })
    if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Expected public notice PDF')
    await tools.capture.save(notice ? 'notice' : 'statement', pdf)
  }
  if (notice) await download($, detail, 'linkBtnNotice')
  if ($('#lbPropertyTaxes').attr('href') !== 'webPropertyTaxes.aspx?dbkey=HOODCAD&id=' + key(id))
    throw Error('Missing or conflicting tax bill link')
  await new Promise(resolve => setTimeout(resolve, 1200))
  const bill = await request({ method: 'GET', url: bills, multiValueQueryString: q })
  const tax = tools.cheerio.load(bill.text())
  if (identify(tax, bill.text(), id).geo !== record.geo || tax('#hfwebprop_id').attr('value') !== key(id))
    throw Error('Mismatched tax bill')
  if (!notice) await download(tax, bills, 'linkBtnStmt')
  await tools.capture.save('bills', bill)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
