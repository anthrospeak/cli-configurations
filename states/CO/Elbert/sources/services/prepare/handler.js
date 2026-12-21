// Elbert County Assessor, EagleWeb public guest search. No session material is captured.
const base = 'https://services.elbertcounty-co.gov/assessor/'
const clean = s => s.replace(/[\s�]+/g,' ').trim()
async function acquireParcel({input, params, tools}) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      typeof input.parcel_id !== 'string' || !/^[1-9]\d{9}$/.test(input.parcel_id) ||
      Object.keys(params || {}).length) throw Error('Expected only a ten-digit Elbert parcel_id string')
  const id = input.parcel_id
  async function request(path, body) {
    await new Promise(resolve => setTimeout(resolve, 900))
    const url = base + path
    return body ? tools.http.request({method:'POST',url,body,headers:{'content-type':'application/x-www-form-urlencoded'}})
                : tools.http.get(url)
  }
  const home = await request('web/')
  if (home.status !== 200 || !home.text().includes('Elbert County, CO EagleWeb') ||
      !home.text().includes('name="guest" value="true"')) throw Error('Public guest search unavailable')
  const guest = await request('web/loginPOST.jsp','guest=true')
  if (guest.status !== 302) throw Error('Public guest entry failed')
  const form = await request('taxweb/search.jsp')
  if (form.status !== 200 || !form.text().includes('name="ParcelNumberID"') ||
      !form.text().includes('name="docTypeTotal" value="8"')) throw Error('Unexpected search form')
  async function save(key,r) {
    if (r.status !== 200 || /jsessionid|csrf|[?&]key=|access_token|AIza|password|sessionid|api_key/i.test(r.text()))
      throw Error('Unavailable or unsafe page ' + key)
    await tools.capture.save(key,r)
  }
  const result = await request('taxweb/results.jsp','AllTypes=ALL&docTypeTotal=8&ParcelNumberID='+id)
  const $ = tools.cheerio.load(result.text())
  const links = $('a[href^="account.jsp?accountNum="]')
  const account = clean(links.first().text())
  const path = 'account.jsp?accountNum=' + account
  if (!/^R\d+$/.test(account) || !clean($('body').text()).includes('ParcelNumberID = '+id+' Showing 1 result on 1 page') ||
      links.toArray().some(e=>$(e).attr('href')!==path) || clean(links.find('font b').text())!==id)
    throw Error('No unique real property account for parcel')
  await save('result',result)
  const summary = await request('taxweb/'+path)
  const p = tools.cheerio.load(summary.text())
  const field = label => clean(p('table.accountSummary strong').filter((_,e)=>clean(p(e).text())===label)
    .parent().clone().children().remove().end().text())
  if (clean(p('#middle h1').text())!=='Account: '+account || field('Parcel Number')!==id ||
      !field('Situs Address') || !field('City')) throw Error('Missing or conflicting account situs')
  await save('summary',summary)
  const menu = p('#left a.null').toArray().map(a=>({url:p(a).attr('href'),label:clean(p(a).text()),
    section:clean(p(a).prevAll('b').first().text())}))
  async function detail(key,item) {
    if (!item || !item.url.startsWith(path+'&doc=') || !/^[A-Za-z0-9.]+$/.test(item.url.split('&doc=')[1]))
      throw Error('Absent or invalid account link '+key)
    const reply = await request('taxweb/'+item.url)
    const doc = tools.cheerio.load(reply.text())
    if (clean(doc('#middle h1').text()).split(' ')[1]!==account || !doc('#left a.null[href="'+item.url+'"]').length)
      throw Error('Incorrect detail account '+key)
    await save(key,reply)
  }
  for (const [i,a] of menu.filter(a=>a.section==='Account Detail').entries()) await detail('detail'+i,a)
  for (const [i,a] of menu.filter(a=>a.label==='Owner Information').entries()) await detail('owner'+i,a)
  await detail('values',menu.find(a=>a.label==='Assessment History'))
  await detail('taxes',menu.find(a=>a.label==='Tax History'))
  const transfers = menu.filter(a=>a.section==='Transfers')
  if (!transfers.length) throw Error('Missing transfers')
  for (const [i,a] of transfers.entries()) await detail('transfer'+i,a)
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
