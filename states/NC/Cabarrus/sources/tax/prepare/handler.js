const clean = value => String(value ?? '').trim().replace(/\s+/g,' ')
function requireId(input,params){
  const id=input?.parcel_id
  if (Object.keys(params||{}).length || !Object.hasOwn(input||{},'parcel_id') || Object.keys(input).length!==1 || typeof id!=='string'|| !/^[0-9]{14}$/.test(id) || /^0+$/.test(id)) throw Error('Expected only a fourteen-digit Cabarrus parcel_id string')
  return id
}
function page(tools,response){
  if(response.status!==200) throw Error('Cabarrus response HTTP '+response.status)
  const $=tools.cheerio.load(response.text())
  if(!/Cabarrus County, NC/.test(clean($('body').text()))) throw Error('Unexpected county page')
  return $
}
// Only the public Web Forms state and controls of this parcel search are posted.
async function submit(tools,$,fields){
  const data={}
  $('input[type=hidden][name]').each((_,node)=>{
    const name=$(node).attr('name')
    if(/^__VIEWSTATE(?:GENERATOR)?$/.test(name)||name.endsWith('_ClientState'))data[name]=$(node).attr('value')||''
  })
  if(!data.__VIEWSTATE) throw Error('Missing public form')
  const body=Object.entries({...data,...fields}).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&')
  return tools.http.request({url, method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'},body})
}
function site(line) {
  const tokens=clean(line).toUpperCase().split(' ')
  if (/\b(?:UNKNOWN|UNASSIGNED|NONE|UNNAMED|NULL|NO ADDRESS|NO SITUS|NO NAME|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE|TBD|TBA|VACANT|MULTIPLE|VARIOUS|NA|UNADDRESSED|PO BOX|P O BOX)\b/.test(tokens.join(' '))) throw Error('Placeholder address')
  const number=tokens.shift()
  const dir=/^(N|S|E|W|NE|SW|NW|SE)$/
  const pre=dir.test(tokens[0])?tokens.shift():null
  const suffixes='Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Rdg Walk'.split(' ')
  const idx=tokens.findIndex((t,i)=>i>0 && suffixes.some(v=>v.toUpperCase()===t))
  const street=tokens.splice(0,Math.max(0,idx)).join(' ')
  const type=tokens.shift(); const suffix=suffixes.find(v=>v.toUpperCase()===type)
  const post=dir.test(tokens[0])?tokens.shift():null
  let unit=null
  if(/^(UNIT|APT|SUITE|STE|#)$/.test(tokens[0])) {tokens.shift(); unit=tokens.shift()||''}
  else if(tokens[0]?.startsWith('#'))unit=tokens.shift().slice(1)
  const city=tokens.join(' ')
  if(!/^[1-9]\d*[A-Z]?$/.test(number)||!suffix||!/^[A-Z0-9 '-]+$/.test(street)||!/[A-Z]/.test(street)||/\b(?:UNIT|APT|STE|SUITE)\b/.test(street+' '+city)|| (pre && post)|| (unit!=null&&!/^[A-Z0-9-]+$/.test(unit)) || (city&&!/^[A-Z][A-Z '-]+$/.test(city))) throw Error('Missing or ambiguous property address')
  return {country_code:'US',state_code:'NC',county_name:'Cabarrus',city_name:city||null,postal_code:null,plus_four_postal_code:null,street_number:number,street_name:street,street_pre_directional_text:pre,street_post_directional_text:post,street_suffix_type:suffix,unit_identifier:unit,route_number:null}
}
const url='https://tax.cabarruscounty.us/RealEstate.aspx'
const prefix='ctl00$contentplaceholderRealEstateSearch$usercontrolRealEstateSearch$'
const target='ctl00$contentplaceholderRealEstateSearchResults$usercontrolRealEstateSearchResult$gridviewSearchResults'
function parcelRow($,id){
  const grid=$('table[id$="_gridviewSearchResults"]')
  const cells=grid.find('tr').last().find('td')
  if(grid.length!==1||grid.find('tr').length!==2||cells.length!==9||clean(cells.eq(0).text())!==id||clean(grid.find('th').eq(2).text())!=='Property Address') throw Error('Expected one Cabarrus parcel')
  const address=clean(cells.eq(2).text())
  site(address)
  return address
}
async function acquireParcel({input,params,tools}){
 const id=requireId(input,params)
 const start=await tools.http.get(url)
 const $=page(tools,start)
 const year=$('select[id$="_dropdownlistTaxYear"] option[selected]').attr('value')
 if(!/^20\d{2}$/.test(year))throw Error('No selected assessment year')
 const searchFields={[prefix+'buttonSearch']:'Search',[prefix+'dropdownlistTaxYear']:year}
 const parts=id.match(/^(\d{4})(\d{2})(\d{4})(\d{4})$/)
 for(const [i,name] of ['Sheet','Block','Parcel','Interest'].entries())searchFields[prefix+'ctrlParcelNumber$txt'+name]=parts[i+1]
 const results=await submit(tools,$,searchFields)
 const list=page(tools,results)
 const address=parcelRow(list,id)
 delete searchFields[prefix+'buttonSearch']; const card=await submit(tools,list,{...searchFields,__EVENTTARGET:target,__EVENTARGUMENT:'Select$0'})
 const record=page(tools,card)
 if(parcelRow(record,id)!==address || clean(record('[id$="_LabelParcelNumber"]').text())!==id || record('table[id$="_gridviewParcelBuilding"] tr').toArray().slice(1).some(row=>clean(record(row).find('td').eq(8).text())!==address))throw Error('Conflicting parcel details')
 await tools.capture.save('results',results)
 await tools.capture.save('assessment',card)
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
