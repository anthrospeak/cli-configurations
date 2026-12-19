const clean=v=>String(v??'').trim().replace(/\s+/g,' ')
const upper=v=>clean(v).toUpperCase()
const valid=id=>typeof id==='string' && /^(?!0+ ?0+$)\d{3}[ A-Z0-9]\d{3}[A-Z0-9]{0,5}$/.test(id)
function address(value,unit=''){
 const line=upper(value)
 const m=/^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]+?) (RD|ST|AV|AVE|BLVD|LN|CT|HWY|WAY|TRL|CIR|DR|PT|TER|PL|PKWY|LOOP|XING|PATH|RUN|CV|EXT|TRCE|ALY|BND|RIDGE|RDG|SQ|WALK)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(line)
 const extra=upper(unit).replace(/^(?:APT |UNIT |STE |SUITE |#)\s*/,'')
 if(!m||/^99999/.test(m[1])||!/[A-Z]/.test(m[3])||/\b(?:PO BOX|P O BOX|UNKNOWN|NONE|NULL|NA|UNNAMED|UNASSIGNED|UNAVAILABLE|TBD|TBA|UNK|N A|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|MULTIPLE|MISSING|UNDEFINED|REDACTED|PENDING|VACANT|VARIOUS|UNDETERMINED|TEST|INVALID)\b/.test(line+' '+extra)||/\b(?:APT|STE|SUITE|UNIT|BLDG|LOT|OR|AND|\d+)\b/.test(m[3])|| (m[6]&&extra&&m[6]!==extra)|| (clean(unit)&&!extra)||((extra||m[6])&&!/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(extra||m[6])))throw Error('Ambiguous Rowan situs')
 return {street_number:m[1],street_name:m[3],street_pre_directional_text:m[2]||null,street_post_directional_text:m[5]||null,street_suffix_type:({AV:'Ave',RIDGE:'Rdg'})[m[4]]||m[4][0]+m[4].slice(1).toLowerCase(),unit_identifier:extra||m[6]||null,city_name:null,county_name:'Rowan',state_code:'NC',country_code:'US',postal_code:null,plus_four_postal_code:null,route_number:null}
}
const url='https://gis.rowancountync.gov/arcgis/rest/services/Public/Building_Permits/MapServer/6/query'
const number=v=>typeof v==='string'&&/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(v)
function day(t){
 if(!Number.isSafeInteger(t)||t<Date.UTC(2007,0))throw Error('Invalid permit timestamp')
 const y=new Date(t).getUTCFullYear()
 const sunday=(m,d,h)=>Date.UTC(y,m,d+(7-new Date(Date.UTC(y,m,d)).getUTCDay())%7,h)
 return new Date(t-(t>=sunday(2,8,7)&&t<sunday(10,1,6)?4:5)*3600000).toISOString().slice(0,10)
}
const query=r=>({where:["sPermitNum='"+r.sPermitNum+"' AND sPacelNum='"+r.sPacelNum+"'"],outFields:['*'],returnGeometry:['false'],f:['json']})
function check(r){
 if(!number(r?.sPermitNum)||!valid(r.sPacelNum)||Object.keys(r).sort().join()!=='dIssued,sPacelNum,sPermitNum')throw Error('Use only the issued permit list row')
 day(r.dIssued)
}
function verify(data,r){
 check(r)
 if(data.error||data.exceededTransferLimit||data.features?.length!==1)throw Error('Missing or duplicate permit')
 const p=data.features[0].attributes
 if(p.TypeName!=='Permit'||!p.PermitType||Object.keys(r).some(k=>r[k]!==p[k]))throw Error('Conflicting issue data')
 const a=address([p.sAddress1,p.sPreDirection,p.sAddress2,p.sStreetT].map(upper).filter(Boolean).join(' '))
 if(a.street_number!==upper(p.sAddress1)||upper(a.street_pre_directional_text)!==upper(p.sPreDirection)||a.street_name!==upper(p.sAddress2)||upper(a.street_suffix_type)!==upper(p.sStreetT).replace(/^AV$/,'AVE'))throw Error('Inconsistent street')
 return {p,a}
}
async function request(tools,q){
 const r=await tools.http.request({url,method:'GET',multiValueQueryString:q})
 if(r.status!==200)throw Error('Permit HTTP '+r.status)
 return r
}
export async function list({tools,from,to,params={},...extra}){
 if(Object.keys(extra).length||Object.keys(params).length||from>to||![from,to].every(d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&new Date(d).toISOString().startsWith(d)))throw Error('Use only calendar issue dates')
 const candidates=new Map()
 let total=0
 const next=d=>new Date(Date.parse(d)+86400000).toISOString().slice(0,10)
 for(let d=from;d<=to;d=next(d)){
 // The layer's DATE operands use Eastern time with daylight saving.
 const reply=await request(tools,{where:["dIssued >= DATE '"+d+"' AND dIssued < DATE '"+next(d)+"'"],outFields:['TypeName,sPermitNum,sPacelNum,dIssued'],orderByFields:['sPermitNum,sPacelNum'],returnGeometry:['false'],f:['json']})
 const data=reply.json()
 if(data.error||data.exceededTransferLimit||!Array.isArray(data.features))throw Error('Incomplete permit day')
 for(const {attributes:p} of data.features){
 total++
 if(day(p.dIssued)!==d)throw Error('Out-of-range issue')
 if(p.TypeName!=='Permit'||!number(p.sPermitNum)||!valid(p.sPacelNum))continue
 const key=p.sPermitNum+' '+p.sPacelNum
 candidates.set(key,candidates.has(key)?null:{sPermitNum:p.sPermitNum,sPacelNum:p.sPacelNum,dIssued:p.dIssued})
 }
 }
 const rows=[...candidates.values()].filter(Boolean)
 return {rows,portal_total:total,listed_count:rows.length,truncated:false,gaps:total===rows.length?[]:[(total-rows.length)+' nonpermit, missing or ambiguous keys']}
}
export async function fetch({tools,input,params={},...extra}){
 if(Object.keys(params).length||Object.keys(extra).length)throw Error('Unexpected permit selectors')
 check(input)
 const response=await request(tools,query(input))
 verify(response.json(),input)
 await tools.capture.save('issued-'+input.dIssued,response)
}
