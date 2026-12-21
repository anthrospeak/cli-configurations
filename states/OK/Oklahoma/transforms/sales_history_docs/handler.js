import { load } from 'cheerio'
const sections = [["fpdbr_24", "Value History"], ["fpdbr_13", "Property Deed Transaction History"]]
const root = 'https://docs.oklahomacounty.org/AssessorWP5/'
const tidy = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const cells = ($, tr) => $(tr).children('td,th').toArray().map(c => tidy($(c).text()))
function confirm($, account) {
  const links = $('a[href^="AN-R.asp?PropertyID="]')
  const row = cells($, links.closest('tr'))
  const key = /^AN-R\.asp\?PropertyID=(\d+)$/.exec(links.attr('href'))?.[1]
  if (links.length !== 1 || !key || row.length !== 5 || row[0] !== account ||
      row[1] !== key || row[4] !== 'A - Active' || !row[3])
    throw invalidSourceRecord;
  return { key, street:row[3] }
}

function inspect($, id, record, number, totals) {
  if (/Database Results Wizard Error/i.test($('body').text())) throw Error('Assessor database error')
  const tr = $('tr').filter((_,r) => /^Account:/.test(tidy($(r).children().first().text())))
  const first = cells($, tr), second = cells($, tr.next('tr'))
  const city = second.at(-1)
  if (tr.length !== 1 || first[0] !== 'Account: ' + id || first.at(-2) !== 'Location:' ||
      first.at(-1) !== record.street || second[0] !== 'Building Name/Occupant:' ||
      !city || tidy($('a[title^="Google Maps"]').attr('href')).split('?q=')[1]?.split('&')[0] !== record.street + ',' + city)
    throw invalidSourceRecord;
  const next = {}
  for (const [form, caption] of sections) {
    const table = $('table').filter((_,t) => tidy($(t).find('tr').first().text()).startsWith(caption))
    if (table.length !== 1) throw Error('Missing table ' + caption)
    const pager = table.find('form')
    const match = /\[(\d+)\/(\d+)\]/.exec(tidy(pager.text()))
    if (pager.length && (!match || pager.attr('name') !== form ||
        pager.find('input[name="PropertyID"]').attr('value') !== record.key))
      throw invalidSourceRecord;
    const current = match ? +match[1] : 1, total = match ? +match[2] : 1
    if (number === 1) totals[form] = total
    if (!total || total > 80 || totals[form] !== total || current !== Math.min(number,total))
      throw Error('Conflicting history page ' + caption + ' ' + number)
    if (current < total) next[form + '_PagingMove'] = ['  >   ']
  }
  return { next, city, first }
}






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

function amount(v) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) throw Error('Invalid amount: '+v)
  return Number(v.replace(/[$,]/g,''))
}
function rows($, heading) {
  const table = $('table').filter((_,t)=>tidy($(t).find('thead').text()).includes(heading))
  if (table.length !== 1) throw Error('Unexpected table: '+heading)
  return table.find('tbody tr').toArray().filter(tr=>!$(tr).find('form').length)
    .map(tr=>({values:cells($,tr),row:$(tr)}))
}

async function mapPreparedRecord({input,readCapture,writeJson,writeRelationship}) {
  const captures = input.captures.captures
  const link = (type,from,to)=>writeRelationship({type,from,to,name:'rel_'+from+'_'+to})
  async function emit(type,name,data,...sources) {
    await writeJson(name,data)
    for (const src of sources) await link(type+'_has_source_http_request',name,'request_'+src)
  }
  async function page(name,path,query) {
    const requests = captures.filter(c=>c.name===name)
    const req = requests[0]?.request
    const q = req?.multiValueQueryString
    if (requests.length!==1 || req.method!=='GET' || req.url!==root+path || !q ||
        Object.keys(q).length!==Object.keys(query).length ||
        Object.keys(query).some(k=>JSON.stringify(q[k])!==JSON.stringify(query[k])))
      throw Error('Inconsistent evidence: '+name)
    const key = 'request_'+name.replace('-','_')
    await writeJson(key,req)
    await link('source_http_request_has_source_document',key,input.capture_documents[name])
    return load(await readCapture(name))
  }

  const id = captures.find(c=>c.name==='account')?.request?.multiValueQueryString?.accountno?.[0]
  if (!/^R\d{9}$/.test(id)) throw invalidSourceRecord;
  const record = confirm(await page('account','RealAccountConfirm.asp',{accountno:[id]}),id)
  const totals={}, valuations=[], sales=[]
  let next={}, $, state
  for(let n=1; ; n++){
    const card = await page('detail-'+n,'AN-R.asp',{PropertyID:[record.key],...next})
    const detail = inspect(card,id,record,n,totals)
    if (n===1) { $=card; state=detail }
    if (detail.city!==state.city || detail.first[1]!==state.first[1]) throw Error('Conflicting property details')
    const source = 'detail_'+n
    if(n<=totals.fpdbr_24){
      const values=rows(card,'Value History')
      if (!values.length) throw Error('Empty assessment page')
      for(const {values:v} of values){
        if(!/^(19|20)\d\d$/.test(v[0]) || valuations.some(t=>t.year===+v[0])) throw invalidSourceRecord;
        valuations.push({year:+v[0],v,source})
      }
    }
    if(n<=totals.fpdbr_13){
      for(const {values:v,row} of rows(card,'Property Deed Transaction History')){
        if(v.length===1 && /no records/i.test(v[0])) continue
        if(v.length!==8) throw Error('Malformed deed row')
        const [when,,kind,book,leaf,price,grantor,grantee]=v
        const instrument = /field_DocumentNumberID=([A-Za-z0-9-]+)'/.exec(row.find('input[name="loc13"]').attr('onclick'))?.[1]
        if(when==='11/11/1911' && !grantor && /^0+$/.test(leaf) && amount(price)===0) continue
        const parts=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(when)
        if(!parts) throw Error('Missing deed date')
        const date=parts[3]+'-'+parts[1].padStart(2,'0')+'-'+parts[2].padStart(2,'0')
        if(new Date(date).toISOString().slice(0,10)!==date || /^(1899-12-30|1900-01-01|1911-11-11)$/.test(date))
          throw invalidSourceRecord;
        for(const a of row.find('a[href*="field_BookPageID"]').toArray()){
          const url = card(a).attr('href')
          if(!url.endsWith('field_BookPageID_DOT_Volume='+book+'&field_BookPageID_DOT_Page='+leaf)) throw Error('Book/page conflict')
        }
        if(instrument && sales.some(s=>s.deed.instrument_number===instrument)) throw invalidSourceRecord;
        const deed={book:book||undefined,page:leaf||undefined,instrument_number:instrument}
        if(/^0+$/.test(leaf) && !instrument) { delete deed.book; delete deed.page }
        sales.push({date,kind,grantor,grantee,deed,source,price:price && price!=='$'?amount(price):null})
      }
    }
    next=detail.next
    if(!Object.keys(next).length){
      if(captures.length!==n+1) throw invalidSourceRecord;
      break
    }
  }
  const field = label => {
    const matches = $('td').filter((_,td)=>tidy($(td).text()).startsWith(label))
    if (matches.length!==1) throw Error('Ambiguous '+label)
    return matches.first()
  }
  const legal = tidy(field('This is not an official legal description').text()).split(/transfer deeds\s*:\s*/i)[1]
  const section=/^Sect (\d+)-T(\d+[NS])-R(\d+[EW])/.exec(tidy(field('Sect ').text()))
  const subdivision=/^(.*?) Block (\S+) Lot (\S+)$/.exec(tidy($('a[href^="SubdivisionSearch.asp"]').text()))
  const realCode=v=>v && !/^0+$/.test(v)?v:null
  const location={section:section?.[1]||null,township:section?.[2]||null,range:section?.[3]||null,
    block:realCode(subdivision?.[2]), lot:realCode(subdivision?.[3])}
  const property={parcel_identifier:id,property_type:'LandParcel',property_legal_description_text:legal || null}
  if (subdivision && !/^UNPLTD\b/.test(subdivision[1])) property.subdivision=subdivision[1]
  const use=state.first[1].replace(/^Type: /,'')
  if (['Residential','Commercial','Agricultural','Industrial'].includes(use)) property.property_usage_type=use
  const buildings=rows($,'Vacant/Improved Land').map(r=>r.values)
  if (buildings.length===1) {
    const [,,status,description,built]=buildings[0]
    if(status==='Improved') property.build_status='Improved'
    if(status==='Vacant') property.build_status='VacantLand'
    if(/^\d{4}$/.test(built) && +built>1600 && +built<=new Date().getUTCFullYear()+1) property.property_structure_built_year=+built
    if(/^Townhouse\b/.test(description)) property.structure_form='TownhouseRowhouse'
  }
  await emit('property','property',property,'account','detail_1')
  await emit('normalized_address','normalized_address',address(record.street,state.city),'account','detail_1')
  await link('property_has_address','property','normalized_address')
  await emit('location','location',location,'detail_1')
  await link('property_has_location','property','location')
  await emit('file','file',{name:'Oklahoma County real account '+id,original_url:root+'AN-R.asp?PropertyID='+record.key},'detail_1')
  await link('property_has_file','property','file')

  const oldest=Math.min(...valuations.map(t=>t.year))
  const parent=tidy(field('Parent Acct:').next('td').text())
  for(const [i,s] of sales.entries()){
    const key='sales_history_'+i
    const facts={ownership_transfer_date:s.date}
    // On a split account, earlier deeds may convey the entire parent tract.
    if(s.price>0 && /^(Deeds|Historical)$/.test(s.kind) && !(parent && +s.date.slice(0,4)<oldest))
      facts.purchase_price_amount=s.price
    await emit('sales_history',key,facts,s.source)
    if(i===0) await link('property_has_sales_history','property',key)
    if(i===0) await link('sales_history_has_file',key,'file')
  }
  if(!sales.length) throw noPublishedTransfer;

}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["building-#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
