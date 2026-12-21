const endpoint='https://services2.arcgis.com/G5vR3cOjh6g2Ed8E/arcgis/rest/services/My_Building_Permit_Permits_Public/FeatureServer/0/query'
function identity(p) {
  if (!Number.isSafeInteger(p.OBJECTID) || p.OBJECTID<=0 || typeof p.permit_no!=='string' ||
      !/^[A-Z0-9-]+$/.test(p.permit_no) || !Number.isSafeInteger(p.last_activity) || p.last_activity<=0)
    throw Error('Incomplete permit identity')
  return {request_identifier:p.permit_no,object_id:String(p.OBJECTID),last_activity:new Date(p.last_activity).toISOString()}
}
const clean = s => String(s ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const title = s => s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, c => c.toUpperCase()) : null
function checkText(s) {
  if (!/[A-Z]/.test(clean(s)) || /\b(UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|NONE|NULL|NOT ASSIGNED|NO (ADDRESS|STREET|SITUS)|N\/?A|TBD|VACANT|PENDING|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|PO BOX)\b/.test(clean(s)))
    throw invalidSourceRecord;
}
function address(num, pre, street, type, post, unit, city, state, zip, plus) {
  checkText(street)
  checkText(city)
  if (!/^[1-9]\d*[A-Z]?$/.test(num) || !/^[A-Z '-]+$/.test(city) || state !== 'NC' ||
      !/^2[78]\d{3}$/.test(zip) || (plus && !/^\d{4}$/.test(plus)) ||
      [pre,post].some(d => d && !/^(N|E|S|W|NE|NW|SE|SW)$/.test(d)))
    throw Error('Invalid Durham situs')
  return {
    street_number: num, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: title(type), street_post_directional_text: post || null, unit_identifier: unit || null,
    city_name: city, county_name: 'Durham', state_code: state, country_code: 'US', postal_code: zip,
    plus_four_postal_code: plus || null, route_number: null,
  }
}

async function mapPreparedRecord({input,readCapture,writeJson,writeRelationship}) {
  const captures=input.captures.captures
  const request=captures[0].request
  const result=JSON.parse(await readCapture('permit'))
  if (captures.length!==1 || captures[0].name!=='permit' || request.url!==endpoint || request.method!=='GET' ||
      request.multiValueQueryString.outFields?.join()!=='*' || result.error || result.exceededTransferLimit ||
      result.features?.length!==1) throw invalidSourceRecord;
  const p=result.features[0].attributes, row=identity(p)
  if (row.request_identifier!==input.captures.request_identifier ||
      row.object_id!==request.multiValueQueryString.objectIds?.join() || !(p.inspections>0))
    throw invalidSourceRecord;
  const m=/^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|NE|SW|SE) )?([A-Z0-9 '-]+) (AVE|RD|ST|LN|DR|PL|CT|CIR|WAY|TRL|BLVD|TER|PKWY|LOOP)(?: (N|S|E|W))?, ([A-Z '-]+), (\d{5})(?:-(\d{4}))?$/.exec(clean(p.address))
  const desc=clean(p.project_desc)
  if (!m || /\b(?:UNIT|APT|SUITE|STE|BLDG|BUILDING \d+|UNITS)\b|#\d/.test(desc+' '+m[3]))
    throw invalidSourceRecord;
  const site=address(m[1],m[2],m[3],m[4],m[5],null,m[6],'NC',m[7],m[8])
  const action=/\bADDITION\b/.test(desc)?'Addition':
    /\b(?:REMODEL|RENOVATE|RENOVATION|ALTERATION|ALTERATIONS|REBUILD)\b/.test(desc)?'Alteration':
    /\bREPAIRS?\b/.test(desc)?'Repair':/\bNEW (?:TH|SFD|HOUSE|HOME|CONSTRUCTION)\b/.test(desc)?'New':null
  const link=(type,from,to)=>writeRelationship({type,from,to,name:'rel_'+from+'_'+to})
  await writeJson('source_http_request',request)
  await link('source_http_request_has_source_document','source_http_request',input.capture_documents.permit)
  await writeJson('normalized_address',site)
  await writeJson('property_improvement',{
    permit_number:p.permit_no,improvement_type:action==='Addition'?'BuildingAddition':
      /\b(?:SFD|NEW TH|SINGLE FAMILY)\b/.test(desc)?'ResidentialConstruction':'GeneralBuilding',
    improvement_action:action,improvement_status:null,completion_date:null,contractor_type:null,
  })
  for (const name of ['normalized_address','property_improvement']) await link(name+'_has_source_http_request',name,'source_http_request')
  await link('property_improvement_has_address','property_improvement','normalized_address')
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
