const clean = value => (value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|N\/A|T B D|NOT AVAILABLE|NOT PROVIDED|NO SITUS|UNNAMED|UNASSIGNED|UNDETERMINED|INVALID|NA|N A|NOT ASSIGNED|NO ADDRESS|NO NAME|NO STREET|UNAVAILABLE|REDACTED|VACANT|TBD|PENDING|NONE|NULL|UNK|VARIOUS|MULTIPLE|TEST|MISSING|UNADDRESSED)\b|^X+$/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes = 'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(' ')
function suffixOf(type) {
  return suffixes.find(t => t.toUpperCase() === type) ||
    ({STREET:'St', ROAD:'Rd', AVENUE:'Ave', BOULEVARD:'Blvd', DRIVE:'Dr', LANE:'Ln',
      COURT:'Ct', PLACE:'Pl', HIGHWAY:'Hwy', PARKWAY:'Pkwy', CIRCLE:'Cir', TRAIL:'Trl'})[type]
}
function address(number, pre, name, type, post, unit, city, zip) {
  const suffix = suffixOf(type)
  const route = /^(?:(?:US|STATE|ID) )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}/.test(number) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:UNIT|SUITE|STE|APT|APARTMENT|BLDG|LOT|TRLR|BOX|AND|N|E|S|W|NW|NE|SE|SW)\b/.test(name) ||
      [name, unit, city].some(x => invalid.test(x.replaceAll('.', ''))) ||
      (pre && !direction.test(pre)) || (post && !direction.test(post)) ||
      (type && !suffix) || (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(?:0+|APT|UNIT|SUITE|STE|BLDG)$/.test(unit))) ||
      !/^[A-Z][A-Z '-]+$/.test(city) || !/^83[67]\d\d(?:-\d{4})?$/.test(zip))
    throw invalidSourceRecord;
  return {
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix || null, street_post_directional_text: post || null,
    route_number: route?.[1] || null, unit_identifier: unit || null,
    city_name: city, state_code: 'ID', county_name: 'Ada', country_code: 'US',
    postal_code: zip.slice(0, 5), plus_four_postal_code: zip.slice(6) === '0000' ? null : zip.slice(6) || null,
  }
}

// City of Boise PDS High Impact Building Permits. IssuedDate is an ArcGIS DateOnly field.
const endpoint = 'https://services1.arcgis.com/WHM6qC35aMtyAAlN/arcgis/rest/services/PDS_BuildingPermits_HighImpact/FeatureServer/0/query'
function day(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value)
    throw invalidSourceRecord;
  return value
}
function query({OBJECTID, GlobalID, RecordID, IssuedDate}) {
  if (!Number.isSafeInteger(OBJECTID) || OBJECTID <= 0 ||
      typeof GlobalID !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(GlobalID) ||
      typeof RecordID !== 'string' || !/^BLD\d{2}-\d{5}$/.test(RecordID))
    throw Error('Invalid Boise permit key')
  return {where:["OBJECTID=" + OBJECTID + " AND GlobalID='" + GlobalID + "' AND RecordID='" + RecordID +
    "' AND IssuedDate=DATE '" + day(IssuedDate) + "'"], outFields:['*'], returnGeometry:['false'], f:['json']}
}
function records(data) {
  if (data.error || !Array.isArray(data.features) || data.objectIdFieldName !== 'OBJECTID' ||
      data.globalIdFieldName !== 'GlobalID') throw invalidSourceRecord;
  return data.features.map(feature => feature.attributes)
}
function permit(data) {
  const rows = records(data)
  if (data.exceededTransferLimit || rows.length !== 1) throw invalidSourceRecord;
  const a = rows[0]
  query(a)
  if (a.IssuedDate > new Date().toISOString().slice(0,10) ||
      (a.ReceiveDate != null && day(a.ReceiveDate) > a.IssuedDate) ||
      (a.FinaledDate != null && day(a.FinaledDate) < a.IssuedDate) ||
      (a.ReceivedYear != null && a.ReceiveDate && String(a.ReceivedYear) !== a.ReceiveDate.slice(0,4)))
    throw invalidSourceRecord;
  if (a.ParcelNumber && (typeof a.ParcelNumber !== 'string' || !/^[A-Z](?!0{10}$)\d{10}$/.test(a.ParcelNumber)))
    throw Error('Ambiguous permit parcel')
  if (!['Issued','Issued Revision Pending','Finaled'].includes(a.PermitStatus))
    throw Error('Unconfirmed issuance status')
  // The geocoder may point to a different street or city. Only accept a complete,
  // exact point match to the permit situs, including any unit, before using its ZIP.
  const line = clean(a.PropertyAddress), city = clean(a.City)
  const geo = /^(.+), BOISE, ID, (837\d{2}(?:-\d{4})?)$/.exec(clean(a.Match_addr))
  if (city !== 'BOISE' || !['IDAHO','ID'].includes(clean(a.State)) || !geo || geo[1] !== line ||
      a.Score !== 100 || a.Status !== 'M' || !['PointAddress','Subaddress'].includes(a.Addr_type))
    throw invalidSourceRecord;
  const parsed = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?(.+?) ([A-Z]+)(?: ([NS][EW]?|[EW]))?(?:,? (?:#\s*|(?:UNIT|SUITE|STE|APT|BLDG) ?#? ?)([A-Z0-9-]+))?$/.exec(line)
  if (!parsed || !suffixOf(parsed[4]) || (a.Addr_type === 'Subaddress' && !parsed[6]))
    throw Error('Ambiguous permit street or unit')
  const [,number,pre,street,type,post,unit] = parsed
  const site = address(number,pre,street,type,post,unit || '',city,geo[2])
  for (const value of [a.RecordName,a.Description]) {
    const text = clean(value).replaceAll('.','')
    for (const match of text.matchAll(/\b(?:SUITE|STE|APT|UNIT) #?([A-Z]?\d+[A-Z-]*|[A-Z])\b/g))
      if (match[1] !== unit) throw invalidSourceRecord;
    for (const match of text.matchAll(/\b(\d+ [NSEW] [A-Z0-9 '-]+?) (STREET|ST|AVENUE|AVE|RD|ROAD|DRIVE|DR|LN|LANE|WAY|PL|BLVD|CT)\b/g))
      if (match[1] !== [number,pre,street].filter(Boolean).join(' ') || suffixOf(match[2]) !== suffixOf(type))
        throw invalidSourceRecord;
  }
  return {a,site}
}

function checkRequest(capture, name, expected) {
  const req = capture?.request, q = req?.multiValueQueryString
  if (capture?.name !== name || req?.url !== endpoint || req.method !== 'GET' || req.body != null ||
      !q || Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
}
async function writer({input, writeJson, writeRelationship}, capture, title) {
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_' + to})
  async function entity(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const doc = input.capture_documents?.[capture.name]
  if (!doc) throw Error('Missing embedded document')
  await writeJson('source_http_request', capture.request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  const queryString = Object.entries(capture.request.multiValueQueryString)
    .map(([key, values]) => key + '=' + encodeURIComponent(values[0]).replaceAll("'", '%27').replaceAll('*','%2A')).join('&')
  await entity('file', {name:title, document_type:'BuildingPermit', original_url:endpoint + '?' + queryString})
  return {entity, link}
}

async function mapPreparedRecord(ctx) {
  const captures = ctx.input.captures.captures
  if (captures.length !== 1) throw invalidSourceRecord;
  const {a,site} = permit(JSON.parse(await ctx.readCapture('permit')))
  checkRequest(captures[0],'permit',query(a))
  const {entity,link} = await writer(ctx,captures[0],'City of Boise building permit ' + a.RecordID)
  const work = a.TypeOfWork
  let kind = 'GeneralBuilding'
  if (work === 'Demolition' || a.TypeOfPermit === 'Demolition') kind = 'Demolition'
  else if (work === 'Addition') kind = 'BuildingAddition'
  else if (/^502-|^514-/.test(a.RecordTypeAlias)) kind = 'CommercialConstruction'
  else if (/^506-/.test(a.RecordTypeAlias)) kind = 'ResidentialConstruction'
  else if (/^416-/.test(a.RecordTypeAlias)) kind = 'SiteDevelopment'
  else if (/^428-/.test(a.RecordTypeAlias))
    kind = /\broof(?:ing)?\b/i.test(a.Description) ? 'Roofing' : 'ExteriorOpeningsAndFinishes'
  const action = {New:'New',Addition:'Addition',Alteration:'Alteration',Repair:'Repair',Demolition:'Remove',
    'Tenant Improvement (1st Time)':'Alteration'}
  await entity('property_improvement',{
    permit_number:a.RecordID, permit_issue_date:a.IssuedDate, application_received_date:a.ReceiveDate,
    improvement_status:a.PermitStatus === 'Finaled' ? 'Completed' : 'Permitted',
    improvement_type:kind, improvement_action:action[work] || null,
    permit_close_date:a.FinaledDate, completion_date:null, contractor_type:null,
  })
  await link('property_improvement_has_address','property_improvement',await entity('normalized_address',site))
  await link('property_improvement_has_file','property_improvement','file')
  if (a.ParcelNumber) {
    const usage = {'Single Family Dwelling':'Residential','Multiple Family Dwelling':'Residential',
      Industrial:'Industrial',Commercial:'Commercial'}
    await entity('property',{
      parcel_identifier:a.ParcelNumber, property_type:'LandParcel', property_legal_description_text:null,
      property_usage_type:usage[a.TypeOfUse], zoning:clean(a.ZoningDistrict) || undefined,
    })
    await link('property_has_property_improvement','property','property_improvement')
    await entity('parcel',{parcel_identifier:a.ParcelNumber})
    await link('parcel_has_property_improvement','parcel','property_improvement')
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
