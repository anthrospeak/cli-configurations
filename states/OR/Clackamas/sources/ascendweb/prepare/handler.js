const base = 'https://ascendweb.clackamas.us/'
const account = /^(?!00000000)\d{8}$/
const clean = s => s.replace(/\s+/g,' ').trim()
function identify($, id) {
  function field(name) {
    const node=$('[id="MainContent_m'+name+'"]')
    if(node.length!==1) throw Error('Missing or repeated '+name)
    return clean(node.text())
  }
  if(!account.test(id) || field('ParcelNumber')!==id || field('SitusAddressLabel')!=='Property Address') throw Error('Wrong Clackamas property')
  const raw=field('SitusAddress')
  if(!/^[1-9]\d*[A-Z]? .+, [A-Z '-]+, OR 97\d{3}(?:-\d{4})?$/.test(raw) || /\b(?:UNKNOWN|NO SITUS|ADDRESS|TBD|NONE|UNASSIGNED|REDACTED|WITHHELD|UNAVAILABLE|VACANT|MULTIPLE|VARIOUS|PO BOX)\b/i.test(raw))throw Error('Missing or ambiguous property address')
  return raw
}
async function acquireParcel({input,params,tools}){
  if(!input || Array.isArray(input) || Object.keys(input).join()!=='parcel_id' || typeof input.parcel_id!=='string' || !account.test(input.parcel_id) || Object.keys(params||{}).length)throw Error('Provide only an eight-digit parcel_id string')
  const id=input.parcel_id
  const home=await tools.http.get(base)
  if(home.status!==200)throw Error('Property search HTTP '+home.status)
  const $=tools.cheerio.load(home.text())
  const form={}
  $('form#Form1 input[name]').each((_,el)=>{
    const node=$(el)
    if(node.attr('type')==='hidden' || node.attr('type')==='text' || node.attr('id')==='MainContent_mSubmit')form[node.attr('name')]=node.val()||''
  })
  if(!form.__VIEWSTATE || !form.__EVENTVALIDATION || form['_ctl0:MainContent:mSubmit']!=='Account Info' || !Object.hasOwn(form,'_ctl0:MainContent:mParcelID2'))throw Error('Unexpected public account search')
  form['_ctl0:MainContent:mParcelID2']=id
  const result=await tools.http.request({url:base,method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:Object.entries(form).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&')})
  if(result.status!==302 || result.headers.location!=='/parcelinfo.aspx')throw Error('Expected a single account redirect, HTTP '+result.status)
  // The portal resolves both URLs in the current invocation's private cookie jar.
  const report=await tools.http.get(base+'parcelinfo.aspx')
  if(report.status!==200)throw Error('Account summary HTTP '+report.status)
  const doc=tools.cheerio.load(report.text())
  const address=identify(doc,id)
  await tools.capture.save('summary-'+id,report)
  if(!doc('a[href="statement.aspx"]').length)throw Error('Statement link missing')
  const statement=await tools.http.get(base+'statement.aspx')
  if(statement.status!==200 || identify(tools.cheerio.load(statement.text()),id)!==address)throw Error('Conflicting or missing statement')
  await tools.capture.save('statement-'+id,statement)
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
