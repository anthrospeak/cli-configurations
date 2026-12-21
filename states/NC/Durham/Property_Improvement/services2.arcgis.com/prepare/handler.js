const endpoint='https://services2.arcgis.com/G5vR3cOjh6g2Ed8E/arcgis/rest/services/My_Building_Permit_Permits_Public/FeatureServer/0/query'
function identity(p) {
  if (!Number.isSafeInteger(p.OBJECTID) || p.OBJECTID<=0 || typeof p.permit_no!=='string' ||
      !/^[A-Z0-9-]+$/.test(p.permit_no) || !Number.isSafeInteger(p.last_activity) || p.last_activity<=0)
    throw Error('Incomplete permit identity')
  return {request_identifier:p.permit_no,object_id:String(p.OBJECTID),last_activity:new Date(p.last_activity).toISOString()}
}

async function query(tools,fields) {
  const reply=await tools.http.request({method:'GET',url:endpoint,multiValueQueryString:
    Object.fromEntries(Object.entries({f:'json',returnGeometry:'false',...fields}).map(([k,v])=>[k,[String(v)]]))})
  if (reply.status!==200 || reply.json().error) throw Error('Durham permit query failed')
  return reply
}
function day(x) {
  if (typeof x!=='string' || !/^\d{4}-\d\d-\d\d$/.test(x) || new Date(x).toISOString().slice(0,10)!==x)
    throw Error('Expected a calendar date')
  return Date.parse(x)
}
// ArcGIS publishes UTC activity times. This is not the issue date.
export async function list({from,to,params,tools}) {
  if (Object.keys(params || {}).length || day(from)>day(to)) throw Error('Expected only activity dates')
  const end=new Date(day(to)+86400000).toISOString().slice(0,10)
  const where="last_activity >= TIMESTAMP '"+from+" 00:00:00' AND last_activity < TIMESTAMP '"+end+" 00:00:00'"
  const total=(await query(tools,{where,returnCountOnly:true})).json().count
  if (!Number.isSafeInteger(total) || total<0) throw Error('Invalid activity count')
  const rows=[], seen=new Set(), numbers=new Set()
  while(rows.length<total) {
    const page=(await query(tools,{where,outFields:'OBJECTID,permit_no,last_activity',orderByFields:'OBJECTID ASC',resultOffset:rows.length,resultRecordCount:500})).json()
    if (!page.features?.length) throw Error('Incomplete permit page')
    for (const {attributes:p} of page.features) {
      const row=identity(p)
      if (row.last_activity.slice(0,10)<from || row.last_activity.slice(0,10)>to ||
          seen.has(row.object_id) || numbers.has(row.request_identifier)) throw Error('Invalid or repeated permit')
      seen.add(row.object_id)
      numbers.add(row.request_identifier)
      rows.push(row)
    }
    if (rows.length>total || (rows.length===total && page.exceededTransferLimit)) throw Error('Unstable permit count')
  }
  return {rows,portal_total:total,listed_count:rows.length}
}

export async function fetch({input,params,tools}) {
  if (Object.keys(params || {}).length || Object.keys(input || {}).sort().join()!=='last_activity,object_id,request_identifier' ||
      typeof input.object_id!=='string' || !/^[1-9]\d*$/.test(input.object_id) ||
      typeof input.request_identifier!=='string' || !/^[A-Z0-9-]+$/.test(input.request_identifier) ||
      typeof input.last_activity!=='string' || new Date(input.last_activity).toISOString()!==input.last_activity)
    throw Error('Expected unchanged activity row')
  const response=await query(tools,{objectIds:input.object_id,outFields:'*'})
  const result=response.json()
  if (result.exceededTransferLimit || result.features?.length!==1) throw Error('Missing or ambiguous permit')
  const row=identity(result.features[0].attributes)
  if (Object.keys(row).some(k=>row[k]!==input[k])) throw Error('Changed permit activity or identity')
  await tools.capture.save('permit',response)
}
