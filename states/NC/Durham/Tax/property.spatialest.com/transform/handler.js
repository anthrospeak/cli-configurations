const endpoint = 'https://property.spatialest.com/nc/durham-tax/data/getData.php'
const searchBody = id => 'qtype=search_results_byparcel&search_num=' + id
const detailBody = row => 'qtype=view_tax_bill&bill=' + row.Bill + '&taxyear=' + row.TaxYear + '&receipt=' + row.Receipt
function bills(data, id) {
  const rows = data.results
  if (!Array.isArray(rows) || !rows.length || new Set(rows.map(r => r.TaxYear)).size !== rows.length)
    throw Error('Missing or duplicate tax years')
  for (const [i, r] of rows.entries()) {
    if (r.PARID !== id || r.Parcel !== id || r.PersonalProperty || r.YearFor !== r.TaxYear ||
        !/^(19|20)\d\d$/.test(r.TaxYear) || r['Bill#'] !== id.padStart(10, '0') ||
        r.Bill !== [r['Bill#'],r.TaxYear,r.YearFor,'0000','00'].join('-') ||
        r.hasBill !== '1' || !/^\d+$/.test(r.Receipt) || r.rownum !== i + 1 ||
        !r.AssetDescription || r.AssetDescription !== rows[0].AssetDescription)
      throw Error('Unverified real property bill, supplemental levy or conflicting situs')
  }
  return rows
}
function bill(data, r) {
  const b = data.transactions?.[0]
  if (data.transactions?.length !== 1 || b.Parcel !== r.Parcel || b.Bill !== r['Bill#'] ||
      b.BILL_NUMBER !== r.Bill || b.TaxYear !== r.TaxYear || b.YearFor !== r.YearFor ||
      b.AssetDescription !== r.AssetDescription)
    throw Error('Bill detail conflicts with parcel or year')
  return b
}
const clean = s => String(s ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const title = s => s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, c => c.toUpperCase()) : null
function checkText(s) {
  if (!/[A-Z]/.test(clean(s)) || /\b(UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|NONE|NULL|NOT ASSIGNED|NO (ADDRESS|STREET|SITUS)|N\/?A|TBD|VACANT|PENDING|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|PO BOX)\b/.test(clean(s)))
    throw Error('Missing or placeholder address')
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
async function graph({input, writeJson, writeRelationship}, primary) {
  const key = n => 'source_http_request_' + n.replace(/-/g,'_')
  const link = (type,from,to) => writeRelationship({type,from,to,name:'rel_'+from+'_'+to})
  const requests = new Map()
  for (const {name,request} of input.captures.captures) {
    if (requests.has(name)) throw Error('Duplicate capture')
    requests.set(name,request)
    await writeJson(key(name),request)
    await link('source_http_request_has_source_document',key(name),input.capture_documents[name])
  }
  async function entity(type,data,name=type,source=primary) {
    await writeJson(name,data)
    await link(type+'_has_source_http_request',name,key(source))
    return name
  }
  return {link,entity,key,requests}
}
function location(description) {
  return {township:null,range:null,section:null,block:/\bBLK[:#]([A-Z0-9-]+)/.exec(description)?.[1] || null,
    lot:/\bLT#([A-Z0-9-]+)/.exec(description)?.[1] || null}
}
function amount(s) {
  if (typeof s !== 'string' || !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(s))
    throw Error('Invalid bill amount')
  return Number(s.replace(/,/g,''))
}
export async function handler(h) {
  const {link,entity,key,requests} = await graph(h,'search')
  async function read(name,body) {
    const request = requests.get(name)
    if (request?.url !== endpoint || request.method !== 'POST' || request.body !== body)
      throw Error('Mismatched tax request')
    return JSON.parse(await h.readCapture(name))
  }
  const id = /^qtype=search_results_byparcel&search_num=([1-9]\d{0,9})$/.exec(requests.get('search')?.body)?.[1]
  if (!id) throw Error('No REID')
  const rows = bills(await read('search',searchBody(id)),id)
  if (requests.size !== rows.length + 1) throw Error('Unexpected bill count')
  const latest = rows.reduce((a,b) => a.TaxYear > b.TaxYear ? a : b)
  const m = /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|N|S|E|W) )?([A-Z0-9 '-]+?) (ST|AVE|RD|DR|WAY|CT|LN|CIR|PL|BLVD|TER|TRL|PKWY|HWY|LOOP|PATH|RUN|SQ)(?: (NE|NW|SE|SW|N|S|E|W))?(?: (?:UNIT |APT |#)([A-Z0-9-]+))? ([A-Z '-]+) NC (\d{5})(?:-(\d{4}))?$/.exec(clean(latest.AssetDescription))
  if (!m || /\b(UNIT|APT|SUITE|STE)\b/.test(m[7])) throw Error('Unresolved asset address')
  await entity('normalized_address',address(m[1],m[2],m[3],m[4],m[5],m[6],m[7],'NC',m[8],m[9]))
  await entity('tax_authority',{authority_name:'Durham County',authority_category:'County',authority_account_identifier:latest['Bill#']})

  for (const r of [latest,...rows.filter(r => r !== latest)]) {
    const name = 'bill-'+r.TaxYear
    const b = bill(await read(name,detailBody(r)),r)
    const tax = await entity('tax',{
      tax_year:Number(r.TaxYear), property_taxable_value_amount:amount(r.TaxableValue),
      property_assessed_value_amount:amount(b.AssessedValue), yearly_tax_amount:amount(b.TotalDue),
      property_building_amount:null,monthly_tax_amount:null,period_start_date:null,period_end_date:null,
    },'tax_'+r.TaxYear,name)
    await link('tax_has_source_http_request',tax,key('search'))
    const file = await entity('file',{name:'Durham tax bill '+r.Bill,
      original_url:'https://property.spatialest.com/nc/durham-tax/#/parcel/'+id},'file_'+r.TaxYear,name)
    await link('tax_has_file',tax,file)
    if (r === latest) {
      const description = b.ReportGroupDescription && b.ReportGroupDescription !== b.AssetDescription &&
        /\b(?:BLK[:#]|LT#|PL\d)/.test(b.ReportGroupDescription) ? b.ReportGroupDescription : null
      await entity('property',{parcel_identifier:b.Parcel,property_type:'LandParcel',property_legal_description_text:description},'property',name)
      await entity('location',location(description),'location',name)
      await link('property_has_tax_authority','property','tax_authority')
      for (const [type,to] of [['address','normalized_address'],['location','location'],['file',file]])
        await link('property_has_'+type,'property',to)
    }
    await link('property_has_tax','property',tax)
  }
}
