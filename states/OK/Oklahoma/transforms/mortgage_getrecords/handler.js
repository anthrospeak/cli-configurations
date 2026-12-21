function address(line, city) {
  const placeholder = /\b(?:UNKNOWN|NONE|TBD|N\/A|UNASSIGNED|UNAVAILABLE|UNNAMED|NOT ASSIGNED|NO ADDRESS|VACANT|NULL|UNDETERMINED|UNDEFINED|PENDING|NO SITUS|NO STREET|NOT AVAILABLE|NOT APPLICABLE|NOT PROVIDED|N A|PO BOX|P O BOX)\b/
  line = line.toUpperCase().replace(/\./g,'')
  city = city.toUpperCase()
  if (placeholder.test(line+' '+city) || !/^[A-Z][A-Z '-]*$/.test(city))
    throw Error('Missing property address')
  const unit = /\s+(?:(?:UNIT|STE|SUITE|APT)\s+|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  const parts = (unit ? line.slice(0,unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = s => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(parts[0]) ? parts.shift() : null
  const post = dir(parts.at(-1)) ? parts.pop() : null
  const suffix = {ST:'St',AVE:'Ave',BLVD:'Blvd',CIR:'Cir',CT:'Ct',DR:'Dr',HWY:'Hwy',LN:'Ln',PL:'Pl',
    PKWY:'Pkwy',RD:'Rd',TER:'Ter',TERR:'Ter',TRL:'Trl',WAY:'Way',SQ:'Sq',CV:'Cv',XING:'Xing',
    PLZ:'Plz',LOOP:'Loop',RUN:'Run',PT:'Pt',TRCE:'Trce',EXPY:'Expy',PASS:'Pass',PATH:'Path',BND:'Bnd',
    RDG:'Rdg',DRIVE:'Dr',COURT:'Ct',LANE:'Ln',AVENUE:'Ave',ROAD:'Rd',STREET:'St',TERRACE:'Ter'}[parts.at(-1)]
  if (suffix) parts.pop()
  const name=parts.join(' ')
  if (!/^[1-9]\d*[A-Z]?$/.test(street_number) || !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
      !/[A-Z]/.test(name) || /\b(?:APT|STE|UNIT|SUITE|LOT|BLDG|AND|\d+)\b/.test(name) || parts.some(dir))
    throw invalidSourceRecord;
  return {street_number,street_name:name,street_pre_directional_text:pre,street_post_directional_text:post,
    street_suffix_type:suffix || null,unit_identifier:unit?.[1] || null,route_number:null,
    city_name:city, county_name:'Oklahoma',state_code:'OK',country_code:'US',postal_code:null,plus_four_postal_code:null}
}

export const config={timeoutMs:300000}
const clean=s=>s.replace(/\s+/g,' ').trim()
function one(values,label,required=true){
  const set=new Set(values.filter(x=>x!==undefined && x!==null && x!==''))
  if(set.size>1 || (!set.size && required)) throw Error('Missing or conflicting '+label)
  return [...set][0]??null
}
function day(raw){
  const m=/^([a-z]+) (\d\d?),? (\d{4})$/i.exec(raw)
  const month='January February March April May June July August September October November December'.toUpperCase().split(' ').indexOf(m[1].toUpperCase())+1
  const iso=m[3]+'-'+String(month).padStart(2,'0')+'-'+m[2].padStart(2,'0')
  if(new Date(iso).toISOString().slice(0,10)!==iso) throw invalidSourceRecord;
  return iso
}
function money(raw){
  const s=raw.replace(/ /g,'')
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(s) || !Number(s.replace(/,/g,''))) throw Error('Invalid principal')
  return Number(s.replace(/,/g,''))
}
// Treat an illegible transcription as missing. A legible disagreement is fatal.
function writtenAmount(text){
  const m=/^(.+?)\s+(NO|\d\d)\s*\/\s*100\b/i.exec(text)
  if(!m) return null
  const small='ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(' ')
  const tens='ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')
  let total=0,part=0
  for(const word of m[1].toUpperCase().split(/[- ]+/)){
    if(word==='AND') continue
    if(small.includes(word)) part+=small.indexOf(word)
    else if(tens.includes(word)) part+=10*tens.indexOf(word)
    else if(word==='HUNDRED') part*=100
    else if(word==='THOUSAND'||word==='MILLION'){total+=part*(word==='THOUSAND'?1000:1000000);part=0}
    else return null
  }
  return total+part+(Number(m[2])||0)/100
}
function principal(texts,specific){
  const amounts=[],words=[]
  for(const text of texts){
    if(/\b(?:line of credit|revolving|credit (?:limit|line)|not (?:to )?exceed|maximum (?:credit|principal|loan)|home equity conversion|open.end credit|reverse mortgage)\b/i.test(text))
      throw Error('Credit limit or ambiguous facility')
    const clauses=specific?
      [...text.matchAll(/from Mortgagor to Lender, with a loan amount of \$\s*([\d, ]+\.\s*\d\d) and maturing on/gi)]:
      [...text.matchAll(/signed the Note to pay Lender (.{3,260}?) Dollars \(U\.S\. \$\s*([\d, ]+\.\s*\d\d)\s*\) plus interest/gi)]
    if(clauses.length!==1) throw Error('Missing or multiple principal clauses')
    const value=money(clauses[0].at(-1))
    amounts.push(value)
    if(!specific) words.push(writtenAmount(clauses[0][1]))
    for(const m of text.matchAll(/\b(?:principal (?:sum|amount)|loan amount|note amount|borrower owes)\b[^$]{0,100}\$\s*([\d, ]+(?:\.\s*\d\d)?)/gi))
      if(money(m[1])!==value) throw Error('Other principal conflict')
  }
  const value=one(amounts,'principal')
  const spelled=one(words,'principal words',false)
  if(spelled!==null && spelled!==value) throw Error('Written and numeric principal disagree')
  if(spelled===null && amounts.length<2) throw Error('Need corroboration of figures')
  return value
}
function collateral(text,specific){
  if(/\b(?:multiple parcels|tract (?:two|2)|condominium unit|additional collateral|commonly known as)\b/i.test(text)) throw invalidSourceRecord;
  const locations=[...text.matchAll(/property (?:is )?located in (?:the )?(?:County of ([a-z]+)|([a-z]+) County)/gi)]
  if(locations.length!==1 || (locations[0][1]||locations[0][2]).toUpperCase()!=='OKLAHOMA') throw Error('Ambiguous collateral county')
  const clauses=specific?[...text.matchAll(/The property is located in Oklahoma County at (.{4,145}?)\s*\. Together with/gi)]:
    [...text.matchAll(/which currently has the address of (.{4,145}?)\s*\(["'“* ]*Property Address["”*® ]*\)/gi)]
  if(clauses.length!==1 || (!specific && (text.match(/has the address of/gi)||[]).length!==1) ||
      /Property Address\s*[:#]|property is also located/i.test(text)) throw invalidSourceRecord;
  const line=clean(clauses[0][1].replace(/\[Street\]\s*\[City\]/gi,' ').replace(/(Oklahoma|OK) ([\d ]+)$/i,(_,st,z)=>st+' '+z.replace(/ /g,'')))
  const m=/^([^,]+),\s*([A-Z '-]+?),? (?:Oklahoma|OK) (\d{5})(?:-(\d{4}))?$/i.exec(line)
  if(!m || m[3]==='00000' || /[a-z]\d/i.test(m[1].replace(/^\d+[a-z]? /i,''))) throw Error('Unreadable street or city')
  return {written:line,site:{...address(m[1],m[2]),postal_code:m[3],plus_four_postal_code:m[4]||null}}
}
function stamp(pages,number,recorded){
  let header
  for(const [i,page] of pages.entries()){
    const matches=Object.values(page).map(s=>/^(?:[A-Z ]{1,6} )?(\d{10,20}) B: (\d+) P: (\d+) (\d\d)\/(\d\d)\/(\d{4}) \d{1,2}:\d\d(?::\d\d)? [AP]M (?:Pgs: (\d+)|Page (\d+) of (\d+))\b/.exec(clean(s))).filter(Boolean)
    if(matches.length!==Object.keys(page).length) throw Error('Missing recorder stamp on page '+(i+1))
    for(const m of matches){
      if(!header) header={book:m[2],page:m[3],count:+m[7]}
      if(m[1]!==number || m[2]!==header.book || +m[3]!==+header.page+i || [m[6],m[4],m[5]].join('-')!==recorded ||
         (i? +m[8]!==i+1 || +m[9]!==header.count : +m[7]!==header.count)) throw Error('Recorder stamp mismatch')
    }
  }
  if(!header || pages.length!==Math.min(4,header.count)) throw Error('Missing scan pages')
  return header
}
function validMin(s){
  return /^\d{18}$/.test(s) && [...s].reduce((a,c,i)=>{ const n=+c*(i%2?1:2); return a+n-(n>9?9:0) },0)%10===0
}
async function mapPreparedRecord({input,readCaptureBytes,ocr,writeJson,writeRelationship}){
  const captures=input.captures.captures
  const {name,request}=captures[0]
  const number=/^https:\/\/getrecords\.oklahomacounty\.org\/web\/document\/servepdf\/DEGRADED-DOC(?:\d+S\d+|C\d+)\.1\.pdf\/(\d{8,20})\.pdf$/.exec(request.url)?.[1]
  const recorded=/^instrument-(\d{4}-\d\d-\d\d)$/.exec(name)?.[1]
  const query=request.multiValueQueryString
  if(captures.length!==1 || request.method!=='GET'||!number||!recorded||!query||Object.keys(query).length!==3||
     query.index?.join()!=='1'||query.allowDownload?.join()!=='true'||query.allowPrint?.join()!=='true') throw invalidSourceRecord;
  const pages=ocr(readCaptureBytes(name),{pages:4,engines:true})
  const info=stamp(pages,number,recorded)
  const lines=Object.keys(pages[0]).filter(k=>pages.every(p=>typeof p[k]==='string' && p[k].trim())).map(k=>pages.map(p=>p[k]).join('\n'))
  if(!lines.length || lines.some(s=>!/^MORTGAGE$/mi.test(s) || /(?:RELEASE|MODIFICATION|ASSIGNMENT|SATISFACTION) OF (?:THE )?MORTGAGE\b/i.test(s) || !/Oklahoma County - State of Oklahoma/i.test(s)))
    throw invalidSourceRecord;
  const texts=lines.map(clean)
  const specific=texts.every(s=>/A\. Specific Debts\./i.test(s))
  const value=principal(texts,specific)
  const sites=texts.map(t=>collateral(t,specific))
  const site=JSON.parse(one(sites.map(v=>JSON.stringify(v.site)),'property address'))
  const find=(regex,fn=m=>m[1])=>texts.flatMap(s=>[...s.matchAll(regex)].map(fn))
  const lender=one(specific?find(/\bLENDER: (.+?) Organized and existing/gi):
    find(/\(B\) ["“']?Lender["”']? is (.+?)\. Lender is (?:a|an) /gi,m=>m[1].replace(/, A [A-Z ]+ Corporation NMLS: \d+$/i,'').replace(/\.\.$/,'.')),'lender')
  if(lender.length>100 || /\b(?:NMLS|MERS|nominee|address)\b/i.test(lender)) throw invalidSourceRecord;
  const note=one(find(specific?/A promissory note or other agreement, No\. [\d-]+, dated ([A-Za-z]+ \d\d?,? \d{4}), from Mortgagor/gi:/promissory note dated ([A-Za-z]+ \d\d?,? \d{4})/gi,m=>day(m[1])),'note date')
  const end=one(find(/(?:maturing on|debt in full not later than) ([A-Za-z]+ \d\d?,? \d{4})/gi,m=>day(m[1])),'maturity')
  if(note>recorded||end<=note) throw Error('Inconsistent term')
  const parcel=one(lines.flatMap(s=>[...s.matchAll(/^(?:A\s*P\s*N|P\s*I\s*N|Parcel (?:ID|Number))\s*#?\s*[:：]\s*([R\d][ \d-]+)$/gim)].map(m=>m[1].replace(/ /g,''))),'parcel',false)
  if(parcel && !/^(?:R?\d{9}|\d{4}-\d{2}-\d{3}-\d{4})$/.test(parcel)) throw invalidSourceRecord;
  const min=one(lines.flatMap(s=>[...s.matchAll(/^M *I *N:?[ ]+([\d -]+)$/gm)].map(m=>m[1].replace(/\D/g,''))),'MIN',false)
  if(min && !validMin(min)) throw Error('Invalid MERS number')
  const checked=label=>texts.some(s=>new RegExp('(?:^| )(?:[×xX☑✓✔]|\\[X\\]) '+label+' Rider','i').test(s))?true:null
  const loan={loan_identifier:'40109:'+number,recording_date:recorded,loan_amount:value,note_amount:value,
    note_date:note,end_date:end,lender_name:lender,property_address_as_written:sites[0].written,
    mers_mortgage_identification_number:min,planned_unit_development_rider_indicator:checked('Planned Unit Development'),
    condominium_rider_indicator:checked('Condominium'),interest_rate_type:checked('Adjustable Rate')?'Adjustable':null,
    mortgage_type:texts.some(s=>/FHA Case (?:No|Number)/i.test(s))?'Fha':null,
    borrower_count:null,loan_purpose_type:null,prepayment_penalty_indicator:null,trustee_name:null,
    loan_closing_date:null,note_rate_percent:null,loan_term_months:null,lien_priority_type:null,occupancy:null}
  const link=(type,from,to)=>writeRelationship({type,from,to,name:'rel_'+from+'_'+to})
  await writeJson('request',request)
  await link('source_http_request_has_source_document','request',input.capture_documents[name])
  async function emit(type,key,data){
    await writeJson(key,data)
    await link(type+'_has_source_http_request',key,'request')
  }
  await emit('loan','loan',loan)
  await emit('deed','deed',{book:info.book,page:info.page,instrument_number:number,deed_type:'Mortgage'})
  await link('loan_has_deed','loan','deed')
  await emit('normalized_address','normalized_address',site)
  await link('loan_has_address','loan','normalized_address')
  if(parcel){
    await emit('parcel','parcel',{parcel_identifier:parcel})
    await link('parcel_has_loan','parcel','loan')
  }
  // The specific debt must explicitly run FROM the sole named mortgagor to the lender.
  if(specific){
    const names=find(/MORTGAGOR: ([A-Z0-9 '.-]+ LLC) An Oklahoma Limited Liability Company/gi)
    if(names.length===texts.length && new Set(names).size===1 && !/\b(?:AND|BANK|TRUST|MERS|LLC .+)\b/i.test(names[0]) &&
       texts.every(t=>(t.match(/MORTGAGOR:/gi)||[]).length===1 &&
         !/other borrower|on behalf of|guaranty|third.party debt/i.test(t.split('B. Future Advances.')[0])) && names[0].toUpperCase()!==lender.toUpperCase()){
      await emit('company','company',{name:names[0],sunbiz_document_number:null})
      await link('company_has_loan','company','loan')
    }
  }else{
    const names=find(/\(A\) ["“']?Borrower["”']? is (.+?), (?:HUSBAND AND WIFE|A SINGLE MAN|A SINGLE WOMAN|AN UNMARRIED (?:MAN|WOMAN)),? currently residing at /gi)
    if(names.length===texts.length && new Set(names).size===1 && !/\b(?:LLC|INC|BANK|TRUST|MERS|CORP|JOINED)\b/.test(names[0])){
      for(const [i,name] of names[0].split(' AND ').entries()){
        const words=name.split(' ')
        if(words.length<2||words.length>4||words.some(s=>!/^[A-Z]+$/.test(s))) continue
        const title=s=>s[0]+s.slice(1).toLowerCase()
        const key='person_'+i,first_name=title(words.shift()),last_name=title(words.pop())
        await emit('person',key,{first_name,last_name,middle_name:words.map(title).join(' ')||null,
          suffix_name:null,prefix_name:null,birth_date:null,us_citizenship_status:null,veteran_status:null})
        await link('person_has_loan',key,'loan')
      }
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
