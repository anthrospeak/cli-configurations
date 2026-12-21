// Edmond's Crystal Reports export uses single-stream pages, one-byte TrueType
// subsets and FlateDecode. The CLI's prepare sandbox has no zlib or PDF module.
function inflate(s) {
  let pos=16, out=''
  const byte=i=>s.charCodeAt(i)
  if(byte(0)!==120 || ((byte(0)<<8)+byte(1))%31 || byte(1)&32) throw Error('Unsupported zlib header')
  function bits(n){
    if(pos+n>(s.length-4)*8) throw Error('Truncated Flate stream')
    let value=0
    for(let j=0;j<n;j++,pos++) value|=((byte(pos>>3)>>(pos%8))&1)<<j
    return value
  }
  function decoder(lengths){
    const codes=new Map()
    let code=0
    for(let n=1;n<=15;n++){
      code*=2
      lengths.forEach((v,i)=>{if(v===n) codes.set((1<<n)+code++,i)})
      if(code>1<<n) throw Error('Invalid Huffman lengths')
    }
    return ()=>{
      let k=1
      for(let n=1;n<=15;n++){
        k=k*2+bits(1)
        if(codes.has(k)) return codes.get(k)
      }
      throw Error('Unknown Huffman code')
    }
  }
  let last
  do{
    last=bits(1)
    const type=bits(2)
    if(type!==2) throw Error('Expected dynamic Huffman PDF stream')
    const nl=257+bits(5), nd=1+bits(5), nc=4+bits(4)
    const sizes=Array(19).fill(0)
    for(const i of [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15].slice(0,nc)) sizes[i]=bits(3)
    const read=decoder(sizes), lengths=[]
    while(lengths.length<nl+nd){
      const v=read()
      if(v<16) lengths.push(v)
      else lengths.push(...Array(v===16?bits(2)+3:v===17?bits(3)+3:bits(7)+11).fill(v===16?lengths.at(-1):0))
    }
    if(lengths.length!==nl+nd || !lengths[256]) throw Error('Invalid Huffman header')
    const literal=decoder(lengths.slice(0,nl)),distance=decoder(lengths.slice(nl))
    for(;;){
      if(out.length>500000) throw Error('Oversized report stream')
      const sym=literal()
      if(sym===256) break
      if(sym<256){ out+=String.fromCharCode(sym); continue }
      const j=sym-257
      const len=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258][j]+
        bits(j<8 || j===28?0:(j>>2)-1)
      const d=distance(), extra=(d>>1)-1
      const back=d<4?d+1:1+((2+d%2)<<extra)+bits(extra)
      if(j>28 || d>29 || back>out.length) throw Error('Invalid Flate repetition')
      const block=out.slice(-back)
      out+=block.repeat(Math.ceil(len/back)).slice(0,len)
    }
  }while(!last)
  let a=1,b=0
  for(let i=0;i<out.length;i++){a=(a+out.charCodeAt(i))%65521; b=(b+a)%65521}
  const n=s.length
  if(b!==byte(n-4)*256+byte(n-3)||a!==byte(n-2)*256+byte(n-1)) throw Error('Report stream checksum')
  return out
}
const tidy=s=>s.replace(/\s+/g,' ').trim()
function report(bytes) {
  if(bytes.length>2000000) throw Error('Unexpected report size')
  let pdf=''
  for(let i=0;i<bytes.length;i+=4096) pdf+=String.fromCharCode(...bytes.slice(i,i+4096))
  if(!pdf.startsWith('%PDF-') || !pdf.includes('Powered By Crystal')) throw Error('Expected Edmond Crystal PDF')
  const objects=new Map()
  for(const m of pdf.matchAll(/(?:^|\n)(\d+) 0 obj\s*([\s\S]*?)endobj/g)) objects.set(m[1],m[2])
  function stream(id){
    const obj=objects.get(id)
    const n=Number(/\/Length (\d+)/.exec(obj)?.[1])
    const start=/stream\r?\n/.exec(obj)
    if(!n || !start || !obj.includes('/FlateDecode')) throw Error('Missing report stream')
    return inflate(obj.slice(start.index+start[0].length).slice(0,n))
  }
  const pages=[...objects.values()].filter(v=>/\/Type \/Page\s/.test(v))
  if(!pages.length || pages.length!==Number(/\/Count (\d+)/.exec(pdf)?.[1])) throw Error('Missing report pages')
  const records=[], ids=new Set(), fonts=new Map()
  let month
  for(const [p,page] of pages.entries()){
    const resources=objects.get(/\/Resources (\d+) 0 R/.exec(page)[1])
    const maps={}
    for(const [,font,key] of resources.matchAll(/\/(\w) (\d+) 0 R/g)){
      if(!fonts.has(key)){
        const map=stream(/\/ToUnicode (\d+) 0 R/.exec(objects.get(key))[1])
        const chars={}
        for(const [,start,end,code] of map.matchAll(/<([\da-f]{2})> <([\da-f]{2})> <([\da-f]{4})>/gi)){
          if(start!==end) throw Error('Unsupported font range')
          chars[parseInt(start,16)]=String.fromCharCode(parseInt(code,16))
        }
        fonts.set(key,chars)
      }
      maps[font]=fonts.get(key)
    }
    const text=stream(/\/Contents \[ (\d+) 0 R \]/.exec(page)[1])
    let x=0,y=0,font,cell
    const cells=[]
    for(const line of text.split(/\r?\n/)){
      const parts=line.split(' '), op=parts.at(-1)
      if(op==='Tf') font=maps[parts[0].slice(1)]
      if(op==='Tm' || op==='Td'){
        x=(op==='Tm'?0:x)+Number(parts.at(-3))
        y=(op==='Tm'?0:y)+Number(parts.at(-2))
        cell={x,y,value:''}
        cells.push(cell)
      }
      if(op==='Tj'||op==='TJ'){
        for(const [,literal] of line.matchAll(/\(((?:\\.|[^\\()])*)\)/g)){
          for(const c of literal.replace(/\\([()\\])/g,'$1')){
            const char=font[c.charCodeAt(0)]
            if(!char) throw Error('Unknown report glyph')
            cell.value+=char
          }
        }
      }
    }
    const all=tidy(cells.map(c=>c.value).join(' '))
    if(!all.includes('City of Edmond Building Services - Monthly Permits Issued') ||
       !all.includes('Page '+(p+1)+' of '+pages.length)) throw Error('Unexpected permit page')
    const header=key=>cells.find(c=>tidy(c.value)===key)
    const start=header('Permit'), address=header('Address'), applicant=header('Applicant'), issued=header('Issued'), desc=header('Description')
    const builder=header('Builder Business'), lot=header('Lot/Block/Addition')
    if(!start || !address || !applicant || !issued || !desc || !lot) throw Error('Missing report headings')
    const entries=cells.filter(c=>Math.abs(c.x-start.x)<1 && c.y<start.y-4 && /^[A-Z]+\d{2}-\d+$/.test(tidy(c.value)))
    const dates=cells.filter(c=>/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(tidy(c.value)))
    if(!entries.length || entries.length!==dates.length) throw Error('Unreconciled permit rows on page '+(p+1))
    for(const entry of entries){
      const row=cells.filter(c=>Math.abs(c.y-entry.y)<2)
      function value(col){
        const found=row.filter(c=>Math.abs(c.x-col.x)<6)
        if(found.length>1) throw Error('Ambiguous permit column')
        return tidy(found[0]?.value||'')
      }
      if(!value(issued)) throw Error('Missing permit date')
      const [m,d,year]=value(issued).split('/')
      const date=year+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0')
      month??=date.slice(0,7)
      const permit=tidy(entry.value)
      if(!date.startsWith(month) || new Date(date).toISOString().slice(0,10)!==date || ids.has(permit) || !value(desc)) throw Error('Conflicting permit '+permit)
      ids.add(permit)
      records.push({permit,date,address:value(address),description:value(desc),builder:builder?value(builder):'',page:p+1})
    }
  }
  return records
}

const files='https://www.edmondok.gov/Archive/ViewFile/Item/'
function valid(date){
  return typeof date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date).toISOString().slice(0,10)===date
}
async function read(tools,id){
  const response=await tools.http.get(files+id)
  if(response.status!==200) throw Error('Permit report HTTP '+response.status)
  return {response,records:report(response.body)}
}
export async function list({from,to,params,tools,...other}) {
  if(Object.keys(params||{}).length || Object.keys(other).length || !valid(from)||!valid(to)||from>to)
    throw Error('Expected only from and to dates')
  const index=await tools.http.request({url:'https://www.edmondok.gov/Archive.aspx',method:'GET',multiValueQueryString:{AMID:['49']}})
  if(index.status!==200) throw Error('Permit archive HTTP '+index.status)
  const $=tools.cheerio.load(index.text())
  const months='January February March April May June July August September October November December'.split(' ')
  const rows=[]
  for(let month=from.slice(0,7);month<=to.slice(0,7);){
    const [year,m]=month.split('-')
    const title=months[+m-1]+' '+year
    const links=$('a[href*="ADID="]').filter((_,a)=>tidy($(a).text())===title)
    const id=/^Archive\.aspx\?ADID=(\d+)$/.exec(links.attr('href'))?.[1]
    if(!id || links.length!==1) throw Error('Missing or ambiguous permit report for '+title)
    const {records}=await read(tools,id)
    for(const {permit,date} of records){
      if(!date.startsWith(month)) throw Error('Archive month conflict')
      if(date>=from && date<=to) rows.push({archive_id:id,permit_number:permit,issue_date:date})
    }
    month=+m===12?(+year+1)+'-01':year+'-'+String(+m+1).padStart(2,'0')
  }
  return rows
}
export async function fetch({input,params,tools}){
  const {archive_id:id,permit_number:permit,issue_date:date}=input||{}
  if(Object.keys(input||{}).length!==3 || Object.keys(params||{}).length ||
     typeof id!=='string' || !/^[1-9]\d*$/.test(id) || typeof permit!=='string' ||
     !/^[A-Z]+\d{2}-\d+$/.test(permit) || !valid(date)) throw Error('Expected an unmodified issued permit row')
  const {response,records}=await read(tools,id)
  if(records.filter(r=>r.permit===permit && r.date===date).length!==1) throw Error('Permit or issue date mismatch')
  await tools.capture.save('permit-'+permit.toLowerCase()+'-'+date,response)
}
