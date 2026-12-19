const unknown = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNDEFINED|NOT AVAILABLE|MULTIPLE|AND|OR|PO BOX|P O BOX)\b/
const suffixes = 'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row'.split(' ')
const endpoint = 'https://services1.arcgis.com/W6gamXPYQeLXrdAd/arcgis/rest/services/Permit_Locations/FeatureServer/0/query'
const clean = x => String(x ?? '').trim().toUpperCase().replace(/\s+/g,' ')
const types = {
  'NEW HOME':'ResidentialConstruction','NEW DECK':'GeneralBuilding','POOL':'PoolSpaInstallation',
  'CHANGE OUT MECHANICAL':'MechanicalHVAC','MECHANICAL':'MechanicalHVAC','ELECTRICAL':'Electrical',
  'PLUMBING':'Plumbing','INC ELEC':'Electrical','INCLUDED ELECTRICAL':'Electrical',
  'INC PLUMB':'Plumbing','INCLUDED PLUMBING':'Plumbing','INC MECH':'MechanicalHVAC',
  'INCLUDED MECHANICAL':'MechanicalHVAC','INC MECH-GAS':'GasInstallation',
  'INCLUDED MECHANICAL-GAS':'GasInstallation','T-POLE':'Electrical','INCLUDED T-POLE':'Electrical',
  'TEMPORARY ELECTRICAL POWER':'Electrical','REMODEL/REPAIR':'GeneralBuilding',
  'DEMOLITION':'Demolition','ADDITION':'BuildingAddition','ROOFING':'Roofing','SOLAR':'Solar',
  'MOBILE HOME ( SINGLE WIDE)':'MobileHomeRV','MOBILE HOME ( DOUBLE WIDE)':'MobileHomeRV'
}
function day(d) {
  if (typeof d !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(d) || d<='1900-01-01' ||
      new Date(d).toISOString().slice(0,10)!==d) throw Error('Expected a calendar date')
  return d
}
function where(row) {
  if (Object.keys(row || {}).sort().join()!=='DateIssued,PermitNumber,request_identifier' ||
      ![row.request_identifier,row.PermitNumber].every(n => typeof n === 'string' && /^(?!0+$)\d{1,20}$/.test(n)) ||
      typeof row.DateIssued!=='string' || !/^\d{4}-\d\d-\d\d [0-2]\d:[0-5]\d:[0-5]\d(?:\.\d{1,9})?$/.test(row.DateIssued))
    throw Error('Expected unchanged project, permit and issuance timestamp')
  day(row.DateIssued.slice(0,10))
  return "ProjectNumber='"+row.request_identifier+"' AND PermitNumber='"+row.PermitNumber+"' AND DateIssued='"+row.DateIssued+"'"
}
const identity = ({ProjectNumber,PermitNumber,DateIssued}) => ({request_identifier:ProjectNumber,PermitNumber,DateIssued})
function permit(data,filter) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1) throw Error('Expected one permit')
  const r = data.features[0].attributes
  if (where(identity(r))!==filter || !Object.hasOwn(types,clean(r.PermitType)) ||
      Number(r.DateIssued.slice(0,4))!==r.PermitYear || Number(r.DateIssued.slice(5,7))!==r.PermitMonth ||
      !/^(?!0+$)\d{3}[A-Z0-9]{5,9}$/.test(clean(r.ParcelID))) throw Error('Permit, date or parcel conflict')
  const match = /^(.*?) (\d{5})(?:-(\d{4}))?$/.exec(clean(r.ParcelAddress))
  if (!match || unknown.test(match[1]) || /^(00000|99999)$/.test(match[2])) throw Error('Missing situs')
  const unit = / (?:UNIT |APT |STE |SUITE |#)\s*([A-Z0-9-]+)$/.exec(match[1])
  const parts = (unit ? match[1].slice(0,unit.index) : match[1]).split(' ')
  const number = parts.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes.find(x => x.toUpperCase()===last)
  const name = parts.join(' ')
  if (!/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) || !suffix || !/^[A-Z0-9 '-]+$/.test(name) ||
      /\b(?:UNIT|APT|STE|SUITE)\b/.test(name) || /^0+$/.test(unit?.[1])) throw Error('Ambiguous street or unit')
  return {r,site:{street_number:number,street_name:name,street_suffix_type:suffix,street_pre_directional_text:pre,
    street_post_directional_text:post,unit_identifier:unit?.[1] || null,city_name:null,postal_code:match[2],
    plus_four_postal_code:match[3] || null,state_code:'NC',county_name:'Brunswick',country_code:'US',route_number:null}}
}
async function query(tools,filter,outFields,options={}) {
  const response = await tools.http.request({method:'GET',url:endpoint,multiValueQueryString:{
    where:[filter],outFields:[outFields],returnGeometry:['false'],f:['json'],...options}})
  if (response.status !== 200) throw Error('Permit service HTTP '+response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Invalid permit query')
  return {response,data}
}
export async function list({from,to,params,tools}) {
  if (Object.keys(params || {}).length || day(from)>day(to)) throw Error('Issue dates only')
  // The service publishes local timestamps as text and rebuilds OBJECTIDs. Use the original stable keys.
  const next = new Date(Date.parse(to)+86400000).toISOString().slice(0,10)
  const filter = "DateIssued >= '"+from+"' AND DateIssued < '"+next+"'"
  const rows = [], seen = new Set()
  let offset = 0, last = 0
  while (true) {
    const {data} = await query(tools,filter,'OBJECTID,ProjectNumber,PermitNumber,DateIssued,PermitType',
      {orderByFields:['OBJECTID ASC'],resultOffset:[String(offset)],resultRecordCount:['1000']})
    for (const {attributes:a} of data.features) {
      if (!Number.isSafeInteger(a.OBJECTID) || a.OBJECTID<=last ||
          a.DateIssued.slice(0,10)<from || a.DateIssued.slice(0,10)>to) throw Error('Unstable permit page')
      last = a.OBJECTID
      if (!Object.hasOwn(types,clean(a.PermitType))) continue
      const row = identity(a), key = where(row)
      if (seen.has(key)) throw Error('Duplicate permit identity')
      seen.add(key)
      rows.push(row)
    }
    if (!data.exceededTransferLimit) return rows
    if (!data.features.length) throw Error('Truncated permit list')
    offset += data.features.length
  }
}
export async function fetch({input,params,tools}) {
  if (Object.keys(params || {}).length) throw Error('No permit parameters')
  const filter = where(input)
  const {response,data} = await query(tools,filter,'*')
  permit(data,filter)
  await tools.capture.save('permit',response)
}
