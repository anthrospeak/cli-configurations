// Only the assessor's account pages. Guest cookies stay in the CLI cookie jar.
const base = 'https://egov.broomfield.org/assessor/'
const clean = s => s.replace(/�/g,' ').replace(/\s+/g,' ').trim()
async function acquireParcel({ input, params, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || typeof input.parcel_id !== 'string' ||
      !/^[0-9]{12}$/.test(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only a 12 digit parcel_id string')
  const id = input.parcel_id
  const post = (path,body) => tools.http.request({method:'POST',url:base+path,body,
    headers:{'content-type':'application/x-www-form-urlencoded'}})
  const login = await tools.http.get(base+'web/')
  if (login.status !== 200 || !/BROOMFIELD County, Colorado EagleWeb/i.test(login.text()) ||
      !/name="guest" value="true"/.test(login.text())) throw Error('Assessor guest search unavailable')
  const guest = await post('web/loginPOST.jsp','guest=true')
  if (guest.status !== 302) throw Error('Guest entry failed')
  const search = await tools.http.get(base+'taxweb/search.jsp')
  if (!search.text().includes('name="ParcelNumberID"')) throw Error('Parcel search unavailable')
  const result = await post('taxweb/results.jsp','AllTypes=ALL&docTypeTotal=7&ParcelNumberID='+id)
  const $ = tools.cheerio.load(result.text())
  const a = $('a[href^="account.jsp?accountNum="]')
  const account = clean(a.first().text())
  if (result.status !== 200 || !/^R\d+$/.test(account) ||
      !clean($('body').text()).includes('ParcelNumberID = '+id+' Showing 1 result on 1 page') ||
      a.toArray().some(x=>$(x).attr('href')!=='account.jsp?accountNum='+account) ||
      clean(a.find('font b').text()).replace(/-/g,'')!==id) throw Error('No unique matching assessor parcel')
  async function save(name,r) {
    if (r.status!==200 || /jsessionid|csrf|[?&]key=|access_token|AIza|password|sessionid/i.test(r.text()))
      throw Error('Unsafe or unavailable account page: '+name)
    await tools.capture.save(name,r)
  }
  await save('result', result)
  const path = 'account.jsp?accountNum='+account
  // The overview embeds a third-party keyed map. Use it for navigation only.
  const overview = await tools.http.get(base+'taxweb/'+path)
  const page = tools.cheerio.load(overview.text())
  const docs = page('a.null').toArray().map(el=>({href:page(el).attr('href'),label:clean(page(el).text())}))
    .filter(a=>a.href.startsWith(path+'&doc=')).map(a=>({code:a.href.split('&doc=')[1],label:a.label}))
  async function read(name,doc) {
    if(!doc || !/^[a-zA-Z0-9.]+$/.test(doc.code)) throw Error('Missing account page '+name)
    const r = await tools.http.get(base+'taxweb/'+path+'&doc='+doc.code)
    const p = tools.cheerio.load(r.text())
    if (clean(p('h1').last().text()).split(' ')[1]!==account || !p('a.null[href="'+path+'&doc='+doc.code+'"]').length)
      throw Error('Account mismatch '+name)
    if (name==='site' && !p('a[href$="PARCELNUMBER='+id+'"]').length) throw Error('Parcel mismatch')
    await save(name,r)
    return p
  }
  await read('site',docs.find(d=>d.code.startsWith(account+'.')))
  const models = docs.filter(d=>d.code.startsWith('MOD'))
  for (const [i,doc] of models.entries()) await read('detail'+i,doc)
  await read('values',docs.find(d=>d.code==='AccountValue'))
  await read('taxes',docs.find(d=>d.code==='TaxDocument'))
  const sales = await read('sales',docs.find(d=>d.code==='SALEHIST'+account))
  const rows = sales('#SelectedGroupHTMLSummary tbody tr').toArray()
  for (const [i,tr] of rows.entries()) {
    const number = clean(sales(tr).children('td').eq(1).text())
    const match = docs.filter(d=>d.label===number && d.code.startsWith('DOC'))
    if(match.length!==1) throw Error('Missing or ambiguous transfer')
    await read('transfer'+i,match[0])
  }
  for(const [i,d] of docs.filter(d=>d.code.startsWith('OWN')).entries()) await read('owner'+i,d)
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
