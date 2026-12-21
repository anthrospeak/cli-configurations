const base = 'https://rod.orangecountync.gov/OrangeNCNW/'
function calendar(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date) ||
      new Date(date).toISOString().slice(0, 10) !== date) throw Error('Expected a recording date')
  return date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
}
function verify(row) {
  calendar(row?.date)
  if (Object.keys(row).sort().join() !== 'book,date,page,request_identifier' ||
      ![row.request_identifier, row.book, row.page].every(x => typeof x === 'string' && /^(?!0+$)\d{1,12}$/.test(x)))
    throw Error('Expected only an unchanged Orange registry row')
}
async function enter(tools) {
  const home = await tools.http.get('https://rod.orangecountync.gov/orangenc/')
  if (home.status !== 200 || !home.text().includes('acknowledge this disclaimer and enter the site'))
    throw Error('Unexpected registry disclaimer')
  const app = await tools.http.get(base + 'application.asp?resize=true')
  if (app.status !== 200 || !app.text().includes('realestatesearch.asp')) throw Error('Registry unavailable')
}
export async function list({ from, to, tools, params = {}, ...extra }) {
  calendar(from)
  calendar(to)
  if (from > to || Object.keys(params).length || Object.keys(extra).length) throw Error('Dates only')
  await enter(tools)
  const rows = new Map()
  async function search(q) {
    const res = await tools.http.request({url: base + 'SearchService.asp', method:'GET',
      multiValueQueryString: Object.fromEntries(Object.entries(q).map(([k,v]) => [k,[String(v)]]))})
    if (res.status !== 200) throw Error('Registry search HTTP ' + res.status)
    return tools.cheerio.load(res.text(), {xmlMode:true})
  }
  for (let date=from;date<=to;date=new Date(Date.parse(date)+86400000).toISOString().slice(0,10)) {
    const day = calendar(date)
    const count = await search({cmd:'search',indextype:3,searchtype:3,codetype:3,fromdate:day,todate:day,sortorder:1,resultstype:1,maxrecordcount:500})
    const total = count('recordcount').text()
    if (!/^\d+$/.test(total) || +total >= 500) throw Error('Incomplete daily index')
    if (+total === 0) continue
    const $ = await search({cmd:'getpage',pagenumber:1,recordsperpage:500,sortfield:'DATE',sortorder:1})
    const entries = $('PageResults > r')
    if (entries.length !== +total) throw Error('Truncated daily index')
    entries.each((i, el) => {
      const field = k => $(el).children(k).text().trim()
      if (field('da') !== day || +field('sn') !== i+1) throw Error('Inconsistent recording day or order')
      if (field('ki') !== 'D/T') return
      const row = {request_identifier:field('dn'),date,book:field('bk'),page:field('pg')}
      verify(row)
      const prior = rows.get(row.request_identifier)
      if (prior && JSON.stringify(prior) !== JSON.stringify(row)) throw Error('Conflicting instrument')
      rows.set(row.request_identifier,row)
    })
  }
  return {rows:[...rows.values()],listed_count:rows.size,truncated:false,gaps:[]}
}
export async function fetch({input,tools,params={},...extra}) {
  if (Object.keys(params).length || Object.keys(extra).length) throw Error('List row only')
  verify(input)
  const {request_identifier:id,book,page,date} = input
  await enter(tools)
  const viewer = await tools.http.request({method:'GET',url:base+'viewimageframe.asp',multiValueQueryString:{
    pagenumber:[page],booknumber:[book],kind:['D/T'],booktype:[''],recdate:[calendar(date)],command:['DOC'],returnTab:['1'],tif2pdf:['true']
  }})
  const $ = tools.cheerio.load(viewer.text())
  const info = $('.detailsPair').toArray().map(e => $(e).text().trim().replace(/\s+/g,' '))
  const path = $('embed').attr('src')
  if (viewer.status !== 200 || info.length < 5 || !info[0].startsWith('Date: '+calendar(date)+' ') ||
      info.slice(1,5).join('|') !== 'DocNo: '+id+'|Kind: D/T|Book: '+book+'|Page: '+page ||
      $('embed').length !== 1 || !/^ProcessedImages\/[0-9_]+doc_\d+\.pdf$/.test(path))
    throw Error('Missing or inconsistent original deed of trust')
  const pdf = await tools.http.get(base+path)
  if (pdf.status !== 200 || pdf.body.subarray(0,5).toString() !== '%PDF-') throw Error('Missing original PDF')
  await tools.capture.save('instrument-'+date+'-'+book+'-'+page,pdf)
}
