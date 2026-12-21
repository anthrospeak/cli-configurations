// Sandoval County Assessor. Enter EagleWeb as a public guest. The overview
// includes a third-party map key and is used only to find Account Detail.
const base = 'https://eaweb.sandovalcountynm.gov/Assessor/'
const clean = s => s.replace(/[\s�]+/g,' ').trim()
async function acquireParcel({input,params,tools}) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length ||
      typeof input.parcel_id !== 'string' || !/^[1-9]\d{12}$/.test(input.parcel_id))
    throw Error('Expected only a Sandoval parcel_id string')
  const id = input.parcel_id
  const post = (path,body) => tools.http.request({method:'POST',url:base+path,body,
    headers:{'content-type':'application/x-www-form-urlencoded'}})
  const welcome = await tools.http.get(base+'web/')
  if (welcome.status!==200 || !/Sandoval County Assessors Office/i.test(welcome.text()) ||
      !tools.cheerio.load(welcome.text())('input[name="guest"][value="true"]').length)
    throw Error('Sandoval public guest entrance unavailable')
  const guest = await post('web/loginPOST.jsp','guest=true')
  if (guest.status!==302) throw Error('Public guest access failed')
  const result = await post('taxweb/results.jsp','AllTypes=ALL&docTypeTotal=4&ParcelNumberID='+id)
  const $ = tools.cheerio.load(result.text())
  const links = $('a[href^="account.jsp?accountNum="]')
  const account = clean(links.first().text())
  const path = 'account.jsp?accountNum='+account
  if (result.status!==200 || !/^R\d+$/.test(account) ||
      !clean($('body').text()).includes('ParcelNumberID = '+id+' Showing 1 result on 1 page') ||
      links.toArray().some(x=>$(x).attr('href')!==path) ||
      clean(links.find('font b').text()).replace(/-/g,'')!==id) throw Error('No unique matching parcel')
  async function save(name,r) {
    if (r.status!==200 || /jsessionid|csrf|[?&]key=|access_token|AIza|password|sessionid/i.test(r.text()))
      throw Error('Unsafe or unavailable page '+name)
    await tools.capture.save(name,r)
  }
  await save('result',result)
  const overview = await tools.http.get(base+'taxweb/'+path)
  const nav=tools.cheerio.load(overview.text())
  const detail=nav('#left a.null').filter((_,a)=>clean(nav(a).text())==='Account Detail')
  const href=detail.attr('href')
  if (overview.status!==200 || detail.length!==1 || !href?.startsWith(path+'&doc='+account+'.'))
    throw Error('Missing account detail')
  async function read(name,url) {
    const doc=url.split('&doc=')[1]
    if(!/^[A-Za-z0-9.]+$/.test(doc) || url!==path+'&doc='+doc) throw Error('Bad document link')
    const reply=await tools.http.get(base+'taxweb/'+url)
    const page=tools.cheerio.load(reply.text())
    if(clean(page('h1').last().text()).split('Account:').pop().trim().split(' ')[0]!==account ||
       !page('#left a.null[href="'+url+'"]').length) throw Error('Wrong account '+name)
    await save(name,reply)
    return page
  }
  const site=await read('site',href)
  const parcel=site('.fieldLabel').filter((_,e)=>clean(site(e).text())==='Parcel Number')
  if (parcel.length!==1 || clean(parcel.nextAll('.field').first().text()).replace(/-/g,'')!==id)
    throw Error('Parcel detail mismatch')
  const entries=site('#left a.null').toArray().map(e=>({url:site(e).attr('href'),
    label:clean(site(e).text()),section:clean(site(e).prevAll('b').first().text())}))

  for (const [name,code] of [['values','AccountValue'],['taxes','TaxDocument']]) {
    const matches=entries.filter(e=>e.url===path+'&doc='+code)
    if(matches.length!==1) throw Error('Missing '+name)
    await read(name,matches[0].url)
  }

  const models=entries.filter(e=>e.section==='Account Detail')
  for (const [i,e] of models.entries()) await read('model'+i,e.url)

  const transfers=entries.filter(e=>e.section==='Transfers')
  for (const [i,e] of transfers.entries()) await read('transfer'+i,e.url)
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
