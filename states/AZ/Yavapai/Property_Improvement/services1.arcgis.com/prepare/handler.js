// Both county archive layers store issue dates as MM/DD/YYYY strings.
const base = 'https://services1.arcgis.com/BajuNXbtZNiBKFkx/arcgis/rest/services/Residential_and_Commercial_Permits_WFL1/FeatureServer/'
function day(d) {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d) || new Date(d).toISOString().slice(0,10) !== d)
    throw Error('Invalid calendar date')
  return d.slice(5,7)+'/'+d.slice(8)+'/'+d.slice(0,4)
}
function validate(row) {
  if (!row || Object.keys(row).sort().join() !== 'issued,layer,object_id,permit' ||
      Object.values(row).some(v=>typeof v !== 'string') || !/^[01]$/.test(row.layer) ||
      !/^[1-9]\d*$/.test(row.object_id) || !/^[A-Z0-9-]+$/.test(row.permit) || !day(row.issued))
    throw Error('Expected a Yavapai permit list row')
}
async function query(tools,layer,values) {
  const response = await tools.http.request({url:base+layer+'/query',method:'GET',
    multiValueQueryString:{f:['json'],returnGeometry:['false'],...values}})
  if (response.status !== 200) throw Error('Yavapai permits HTTP '+response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features)) throw Error('Incomplete permits query')
  return {response,rows:data.features.map(f=>f.attributes)}
}
export async function list({from,to,tools,params}) {
  if (Object.keys(params || {}).length || from > to) throw Error('Dates only')
  day(from)
  day(to)
  const rows = []
  for (let date=from; date<=to; date=new Date(Date.parse(date)+86400000).toISOString().slice(0,10)) {
    for (const layer of ['0','1']) {
      const result = await query(tools,layer,{where:["IssueDate='"+day(date)+"'"],
        outFields:['OBJECTID,Permit_,IssueDate'],orderByFields:['OBJECTID ASC']})
      let previous = 0
      for (const a of result.rows) {
        if (a.IssueDate !== day(date) || a.OBJECTID <= previous) throw Error('Conflicting permit list')
        previous = a.OBJECTID
        const row = {layer,object_id:String(a.OBJECTID),permit:a.Permit_,issued:date}
        validate(row)
        rows.push(row)
      }
    }
  }
  return {rows,portalTotal:rows.length}
}
export async function fetch({input,tools,params}) {
  if (Object.keys(params || {}).length) throw Error('No additional selectors')
  validate(input)
  const {response,rows} = await query(tools,input.layer,{objectIds:[input.object_id],outFields:['*']})
  if (rows.length !== 1 || String(rows[0].OBJECTID)!==input.object_id ||
      rows[0].Permit_!==input.permit || rows[0].IssueDate!==day(input.issued))
    throw Error('Changed permit, date or feature')
  await tools.capture.save('permit',response)
}
