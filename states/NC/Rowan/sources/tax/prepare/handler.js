const modes=["profileall", "value_history", "tax_bills_int"]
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
const url='https://tax.rowancountync.gov/Datalets/Datalet.aspx'
const query=(id,mode)=>({mode:[mode],UseSearch:['no'],pin:[id]})
function field($,table,label){
 const rows=$('table[id="'+table+'"] tr').toArray().filter(r=>clean($(r).children('td').first().text())===label)
 if(rows.length>1)throw Error('Duplicate '+label)
 return rows.length?clean($(rows[0]).children('td').eq(1).text()):''
}
function verify($,id,mode){
 const line=clean($('h1 td.DataletHeaderBottom[align=right]').text())
 if(!valid(id)|| !/Rowan County/i.test($('title').text()) || clean($('h1 td.DataletHeaderTop[align=left]').text())!=='PARID: '+id||$('h1 td.DataletHeaderBottom[align=right]').length!==1 || (mode==='profileall'&&(field($,'Parcel','Parcel ID:')!==id||field($,'Parcel','Prop Address:')!==line)))throw Error('Wrong parcel or conflicting property address')
 address(line)
 return line
}

async function acquireParcel({input,params={},tools,...extra}){
 if(Object.keys(extra).length||Object.keys(params).length||Array.isArray(input)||Object.keys(input||{}).join()!=='parcel_id'||!valid(input.parcel_id))throw Error('Expected only Rowan parcel_id')
 const id=input.parcel_id
 let line
 for(const mode of modes){
 const reply=await tools.http.request({url,method:'GET',multiValueQueryString:query(id,mode)})
 if(reply.status!==200)throw Error('Rowan HTTP '+reply.status)
 const current=verify(tools.cheerio.load(reply.text()),id,mode)
 if(line&&current!==line)throw Error('Conflicting situs')
 line=current
 await tools.capture.save(mode.replace(/_/g,'-'),reply)
 }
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
