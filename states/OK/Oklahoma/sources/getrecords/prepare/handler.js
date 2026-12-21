const root='https://getrecords.oklahomacounty.org/web/'
const search='DOCSEARCH25S5'
const clean=s=>s.replace(/\s+/g,' ').trim()
const valid=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) && new Date(d).toISOString().slice(0,10)===d
const us=d=>d.slice(5,7)+'/'+d.slice(8)+'/'+d.slice(0,4)
async function request(tools,path,body){
  const headers={'X-Requested-With':'XMLHttpRequest'}
  if(body!==undefined) headers.Accept='application/json, text/javascript, */*; q=0.01'
  const r=await tools.http.request({url:root+path,headers,...(body===undefined?{method:'GET'}:{method:'POST',body})})
  if(r.status!==200) throw Error('Clerk HTTP '+r.status)
  return r
}
async function start(tools,params){
  if(Object.keys(params||{}).length!==1 || params.disclaimerApproved!==true) throw Error('Review and accept the Oklahoma County Clerk public access disclaimer')
  const page=(await request(tools,'user/disclaimer')).text()
  if(!page.includes('submitDisclaimerAccept') || !page.includes('indemnify and hold harmless') || !page.includes('Oklahoma County Clerk'))
    throw Error('Review changed disclaimer')
  if((await request(tools,'user/disclaimer','')).json()!==true) throw Error('Disclaimer not accepted')
}
export async function list({from,to,tools,params,...rest}){
  if(!valid(from)||!valid(to)||from>to||Object.keys(rest).length) throw Error('Expected only recording dates')
  await start(tools,params)
  const $=tools.cheerio.load((await request(tools,'search/'+search)).text())
  const form=$('form[action="/web/searchPost/'+search+'"]')
  if(form.length!==1 || form.find('[name="field_RecordingDateID_DOT_StartDate"],[name="field_RecordingDateID_DOT_EndDate"]').length!==2)
    throw Error('Missing date fields')
  const fields=form.serializeArray().map(({name,value})=>[name,name==='field_RecordingDateID_DOT_StartDate'?us(from):
    name==='field_RecordingDateID_DOT_EndDate'?us(to):value])
  const body=fields.map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&')
  const result=(await request(tools,'searchPost/'+search,body)).json()
  const messages=Object.values(result.validationMessages||{}).flat()
  if(!result.totalPages && messages.length && messages.every(m=>/^no (results|records|documents)( found)?\.?$/i.test(m))) return []
  if(messages.length || !Number.isSafeInteger(result.totalPages) || result.totalPages<0 || result.totalPages>100 ||
     (result.totalPages && result.currentPage!==1)) throw Error('Unexpected Clerk results or excessive range')
  const rows=[], seen=new Set(), numbers=new Set()
  let count=0
  for(let i=1;i<=result.totalPages;i++){
    const page=tools.cheerio.load((await request(tools,'searchResults/'+search+'?page='+i)).text())
    const all=clean(page.root().text())
    const m=/Showing page (\d+) of (\d+) for ([\d,]+) Total Results/i.exec(all)
    if(!m || +m[1]!==i || +m[2]!==result.totalPages || /(?:limited to|maximum of|more than|first) [\d,]+ (?:results|records|documents)/i.test(all))
      throw Error('Unverified search page or result cap')
    const total=Number(m[3].replace(/,/g,''))
    if(!total || (i>1 && count!==total)) throw Error('Changed result total')
    count=total
    for(const el of page('li.ss-search-row').toArray()){
      const row=page(el), id=row.attr('data-documentid'), heading=clean(row.find('h1').text())
      if(!/^DOC(?:\d+S\d+|C\d+)$/.test(id)||seen.has(id)||row.attr('data-href')!=='/web/document/'+id+'?search='+search)
        throw Error('Ambiguous Clerk row')
      seen.add(id)
      if(!/[•\u0095] MORTGAGE$/.test(heading)) continue
      const number=/^(\d+) [•\u0095]/.exec(heading)?.[1]
      const date=/Recording Date\s*(\d\d)\/(\d\d)\/(\d{4})/.exec(clean(row.text()))
      if(!date||!number||numbers.has(number)) throw Error('Missing or duplicate mortgage identifier')
      const day=date[3]+'-'+date[1]+'-'+date[2]
      if(!valid(day)||day<from||day>to) throw Error('Unexpected recording date')
      numbers.add(number)
      rows.push({document_id:id,instrument_number:number,recording_date:day})
    }
  }
  if(seen.size!==count) throw Error('Incomplete Clerk list')
  return rows
}

export async function fetch({input,tools,params}){
  const {document_id:id,instrument_number:number,recording_date:date}=input||{}
  if(Object.keys(input||{}).length!==3 || typeof id!=='string'||!/^DOC(?:\d+S\d+|C\d+)$/.test(id)||
     typeof number!=='string'||!/^\d{8,20}$/.test(number)||!valid(date)) throw Error('Expected unchanged mortgage list row')
  await start(tools,params)
  const detail=await request(tools,'document/'+id+'?search='+search)
  const $=tools.cheerio.load(detail.text())
  $('script,style').remove()
  const text=clean($('body').text())
  const viewer=$('#primaryPdfViewerDiv')
  const q=viewer.attr('data-query-id')||''
  if(viewer.length!==1 || viewer.attr('data-image-name')!==number || viewer.attr('data-index')!=='1' ||
     viewer.attr('data-allow-download')!=='true' || viewer.attr('data-pdf-base-url')!=='/web/document-image-pdfjs/'+id ||
     (q && !/^[a-f0-9-]{36}$/i.test(q))) throw Error('No matching public image')
  if(!/Document Type\s*:?\s*MORTGAGE\b/.test(text) || !text.includes('Recording Date: '+us(date)+' ') ||
     !text.includes('Instrument Number: '+number+' ')) throw Error('Clerk date, number or type conflict')
  // The transient viewer query and page containing it are never archived.
  const target='document-image-pdfjs/'+id+'/'+(q?q+'/':'')+number+'.pdf?allowDownload=true&index=1'
  let frame='Processing'
  for(let i=0;i<5 && frame.trim()==='Processing';i++){
    if(i) await new Promise(resolve=>setTimeout(resolve,3000))
    frame=(await request(tools,target)).text()
  }
  const path='document/servepdf/DEGRADED-'+id+'.1.pdf/'+number+'.pdf?index=1&allowDownload=true&allowPrint=true'
  const iframe=tools.cheerio.load(frame)('iframe.ss-pdfjs-lviewer')
  if(iframe.length!==1 || iframe.attr('src')?.split('?file=')[1]!=='/web/'+path) throw Error('No public recorded PDF')
  const scan=await request(tools,path)
  if(scan.body.subarray(0,5).toString()!=='%PDF-' || !scan.body.subarray(-1024).toString().trimEnd().endsWith('%%EOF'))
    throw Error('Incomplete recorded mortgage')
  await tools.capture.save('instrument-'+date,scan)
}
