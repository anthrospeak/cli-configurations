// LINK-GIS Development Tracker publishes final permits, not applications.
// FID locates a feature in the current layer. It is not a permit number.
const url = 'https://services2.arcgis.com/90vxQoG8CT8O1MXs/arcgis/rest/services/DevTracking_Permits_KC_Processing/FeatureServer/0/query'
const fields = 'FID,PERMIT_DAT,PERMIT_TYP,PIDN,ADDRESS,MUNICIPALI,COUNTY'
const query = where => ({where:[where],outFields:[fields],returnGeometry:['false'],f:['json']})
function day(ms) {
 if(!Number.isSafeInteger(ms)||ms<0||ms%86400000||ms>253402214400000) return null
 return new Date(ms).toISOString().slice(0,10)
}
function parse(raw) {
 // Preserve the ArcGIS integer token as an opaque decimal string.
 return JSON.parse(raw.replace(/("FID"\s*:\s*)([1-9]\d*)(?=\s*[,}])/g,'$1"$2"'))
}
function listing(a) {
 if(typeof a?.FID!=='string'||!/^[1-9]\d*$/.test(a.FID)||!day(a.PERMIT_DAT)) throw Error('Missing final permit key or date')
 return {request_identifier:a.FID, date:day(a.PERMIT_DAT),pidn:a.PIDN,address:a.ADDRESS,municipality:a.MUNICIPALI,type:a.PERMIT_TYP,county:a.COUNTY}
}
async function read(tools,q) {
 const response=await tools.http.request({url,multiValueQueryString:q})
 if(response.status!==200) throw Error('Permit service unavailable')
 const data=parse(response.text())
 if(data?.error||!Array.isArray(data?.features)) throw Error('Invalid permit response')
 return {response,data}
}
export async function list({from,to,params,tools}) {
 if(Object.keys(params??{}).length) throw Error('Expected only a date interval')
 const end=day(Date.parse(to)+86400000)
 if(!end||from>to||day(Date.parse(from))!==from||day(Date.parse(to))!==to) throw Error('Invalid date range')
 const q=query("PERMIT_DAT >= DATE '"+from+"' AND PERMIT_DAT < DATE '"+end+"'")
 const rows=[],seen=new Set()
 for(;;) {
  const {data}=await read(tools,{...q,orderByFields:['FID ASC'],resultRecordCount:['500'],resultOffset:[String(rows.length)]})
  for(const feature of data.features) {
   const row=listing(feature.attributes)
   if(row.date<from||row.date>to||seen.has(row.request_identifier)) throw Error('Duplicate or out-of-window permit')
   seen.add(row.request_identifier)
   rows.push(row)
  }
  if(!data.exceededTransferLimit) return {rows,listed_count:rows.length}
  if(!data.features.length) throw Error('Truncated permit list')
 }
}
export async function fetch({input,params,tools}) {
 const id=input?.request_identifier
 if(typeof id!=='string'||!/^[1-9]\d*$/.test(id)||Object.keys(params??{}).length) throw Error('Expected an unchanged permit listing')
 const {response,data}=await read(tools,query('FID='+id))
 if(data.exceededTransferLimit||data.features.length!==1) throw Error('Expected one final permit')
 const a=data.features[0].attributes,row=listing(a)
 if(Object.keys(a).some(k=>!fields.split(',').includes(k))||Object.keys(input).length!==Object.keys(row).length||Object.keys(row).some(k=>row[k]!==input[k])) throw Error('Permit changed since listing')
 await tools.capture.save('final',response)
}
