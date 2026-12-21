const url = 'https://kcgis.kentoncountyky.gov:6443/arcgis/rest/services/PVAWebMap2/MapServer/15/query'
const fields = [
 'PIDN,ADDRESS,STREET_NUM,STREET,STREET_SUFFIX,CITY_TEXT,PARCEL_ZIP',
 'LANDUSE_TEXT,CLASS_TEXT,LEGAL1,LEGAL2,LEGAL3,LEGAL4,Sub_Text,SUB_LOT,GIS_SQFT,GIS_ACRE',
 'YR_BUILT,LV_SQFT,BLDG_SQFT,Structure,Foundation,BasementType,BasementFinish,HeatType,HeatSource,Cooling',
 'TAX_YEAR,LANDVALUE,BLDGVALUE,TOTALASSES,EXMPT_AMT,TAXABLEVAL',
 'RECD_DATE,Sale_Year,Sale_Month,Sale_Day,SALE_TEXT,DEED'
].join(',')
const valid = id => typeof id === 'string' && /^\d{3}-\d{2}-\d{2}-\d{3}\.\d{2}$/.test(id)
const query = id => ({where:["PIDN='"+id+"'"],outFields:[fields],resultRecordCount:['2'],returnGeometry:['true'],outSR:['4326'],f:['json']})

export async function fetch({input,params,tools}) {
 const id=input?.parcel_id ?? input?.request_identifier
 if(!valid(id)||Object.keys(input).length!==1||Object.keys(params??{}).length) throw Error('Expected one Kenton PIDN string')
 const response=await tools.http.request({url,multiValueQueryString:query(id)})
 if(response.status!==200) throw Error('PVA request failed')
 const data=response.json()
 const a=data?.features?.[0]?.attributes
 if(data?.error||data?.exceededTransferLimit||!Array.isArray(data?.features)||data.features.length!==1||a?.PIDN!==id||Object.keys(a).some(k=>!fields.split(',').includes(k))) throw Error('Expected one complete matching PVA record')
 await tools.capture.save('parcel',response)
}
