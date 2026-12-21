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
const url='https://tax.cabarruscounty.us/TaxBill.aspx'
const target='ctl00$contentplaceholderTaxBillSearchResults$tabcontainerSearchResults$tabpanelRegular$usercontrolTaxBillSearchResultsRegular$gridviewSearchResults'
function bills($,id){
 const grid=$('table[id$="_gridviewSearchResults"]')
 if(grid.length!==1||clean(grid.find('th').text()).replace(/\s/g,'')!=='YearBill#Account#OwnerNameOwnerName2OrigLevyBalanceDiscYearPropertyIDPropertyAddress')throw Error('Missing or unexpected regular bill grid')
 const seen=new Set()
 const rows=grid.find('tr').toArray().slice(1).map((row,i)=>{
   const cells=$(row).find('td')
   const field=n=>clean(cells.eq(n).text())
   const key=/^(20\d\d|19\d\d) (\d+)$/.exec(field(0))
   if(!key||seen.has(key[1])||cells.length!==9||clean(cells.eq(7).html().split(/<br\b/i)[0])!==id||!cells.eq(0).find('a').attr('href')?.includes("'"+target+"','Select$"+i+"'")) throw Error('Conflicting or incomplete parcel bill')
   seen.add(key[1])
   return {year:Number(key[1]),bill:key[2],address:field(8),levy:field(4),account:field(1),index:i}
 })
 if(!rows.length)throw Error('No tax bills')
 const current=rows.reduce((a,b)=>a.year>b.year?a:b)
 const address=site(current.address)
 // Older bills can omit the city or compass point, or print that point ahead of the street.
 // Only the newest bill supplies the output address. Reject incompatible history.
 for(const row of rows){
  const other=site(row.address)
  const direction=x=>x.street_pre_directional_text||x.street_post_directional_text
  if(['street_number','street_name','street_suffix_type','unit_identifier'].some(k=>other[k]!==address[k])||(other.city_name&&other.city_name!==address.city_name)||(direction(other)&&direction(other)!==direction(address))) throw Error('Conflicting historical property addresses')
 }
 return {rows,current,address}
}
function checkBill($,id,r){
 const value=k=>{
  const node=$('[id$="_UsercontrolTaxBillSelectedBillDisplay_label'+k+'"]')
  if(node.length!==1)throw Error('Missing bill field '+k)
  return clean(node.text())
 }
 if(value('parNumValue')!==id||value('BillNumberValue')!==r.bill||value('AccountNumberValue')!==r.account||value('PropertyAddress')!==r.address||value('OriginalLevyValue')!==r.levy)throw Error('Bill details conflict with parcel listing')
 return value
}
async function acquireParcel({input,params,tools}){
 const id=requireId(input,params)
 const list=await tools.http.request({url,method:'GET',multiValueQueryString:{parcel:[id]}})
 const $=page(tools,list)
 const {rows}=bills($,id)
 await tools.capture.save('bills',list)
 const controls={}
 $('input[type=text][name],select[name]').each((_,n)=>{
  const name=$(n).attr('name')
  if(name.startsWith('ctl00$contentplaceholdertaxBillSearch$UsercontrolTaxbillSearch$'))controls[name]=$(n).val()||''
 })
 for(const r of rows){
  const result=await submit(tools,$,{...controls,__EVENTTARGET:target,__EVENTARGUMENT:'Select$'+r.index})
  checkBill(page(tools,result),id,r)
  await tools.capture.save('bill'+r.year,result)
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
