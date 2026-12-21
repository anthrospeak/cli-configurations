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
const url='https://gis.rowancountync.gov/arcgis/rest/services/Public/RowanTaxParcels/MapServer/0/query'
const query=id=>({where:["PARCEL_ID='"+id+"'"],outFields:['*'],returnGeometry:['true'],outSR:['4326'],f:['json']})
function parcel(data,id){
 if(!valid(id)||data.error||data.exceededTransferLimit||data.features?.length!==1)throw Error('Expected one Rowan parcel')
 const p=data.features[0].attributes
 if(p?.PARCEL_ID!==id||!p.PROP_ADDRESS||upper(p.ST_SUFFIX))throw Error('Wrong or ambiguous parcel')
 const site=address(p.PROP_ADDRESS,p.UNIT)
 for(const [v,expected] of [[p.PHYSADDR,site.street_number],[p.ST,site.street_number],[p.ST_NAME,site.street_name],[p.PHYSSTREET,site.street_name],[p.PREDIR,site.street_pre_directional_text],[p.SUFDIR,site.street_post_directional_text],[p.ST_TYPE,site.street_suffix_type]]){
 if(upper(v).replace(/^AV$/,'AVE')!==upper(expected))throw Error('Conflicting Rowan street fields')
 }
 return {p,site}
}

async function acquireParcel({input,params={},tools,...extra}){
 if(Object.keys(extra).length||Object.keys(params).length||Array.isArray(input)||Object.keys(input||{}).join()!=='parcel_id'||!valid(input.parcel_id))throw Error('Expected only Rowan parcel_id')
 const id=input.parcel_id
 const response=await tools.http.request({url,method:'GET',multiValueQueryString:query(id)})
 if(response.status!==200)throw Error('GIS HTTP '+response.status)
 parcel(response.json(),id)
 await tools.capture.save('parcel',response)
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
