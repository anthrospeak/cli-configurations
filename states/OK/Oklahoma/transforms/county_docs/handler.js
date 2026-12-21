import { load } from 'cheerio'
const sections = [["fpdbr_24", "Value History"], ["fpdbr_13", "Property Deed Transaction History"]]
const root = 'https://docs.oklahomacounty.org/AssessorWP5/'
const tidy = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const cells = ($, tr) => $(tr).children('td,th').toArray().map(c => tidy($(c).text()))
function confirm($, account) {
  const links = $('a[href^="AN-R.asp?PropertyID="]')
  const row = cells($, links.closest('tr'))
  const key = /^AN-R\.asp\?PropertyID=(\d+)$/.exec(links.attr('href'))?.[1]
  if (links.length !== 1 || !key || row.length !== 5 || row[0] !== account ||
      row[1] !== key || row[4] !== 'A - Active' || !row[3])
    throw invalidSourceRecord;
  return { key, street:row[3] }
}

function inspect($, id, record, number, totals) {
  if (/Database Results Wizard Error/i.test($('body').text())) throw Error('Assessor database error')
  const tr = $('tr').filter((_,r) => /^Account:/.test(tidy($(r).children().first().text())))
  const first = cells($, tr), second = cells($, tr.next('tr'))
  const city = second.at(-1)
  if (tr.length !== 1 || first[0] !== 'Account: ' + id || first.at(-2) !== 'Location:' ||
      first.at(-1) !== record.street || second[0] !== 'Building Name/Occupant:' ||
      !city || tidy($('a[title^="Google Maps"]').attr('href')).split('?q=')[1]?.split('&')[0] !== record.street + ',' + city)
    throw invalidSourceRecord;
  const next = {}
  for (const [form, caption] of sections) {
    const table = $('table').filter((_,t) => tidy($(t).find('tr').first().text()).startsWith(caption))
    if (table.length !== 1) throw Error('Missing table ' + caption)
    const pager = table.find('form')
    const match = /\[(\d+)\/(\d+)\]/.exec(tidy(pager.text()))
    if (pager.length && (!match || pager.attr('name') !== form ||
        pager.find('input[name="PropertyID"]').attr('value') !== record.key))
      throw invalidSourceRecord;
    const current = match ? +match[1] : 1, total = match ? +match[2] : 1
    if (number === 1) totals[form] = total
    if (!total || total > 80 || totals[form] !== total || current !== Math.min(number,total))
      throw Error('Conflicting history page ' + caption + ' ' + number)
    if (current < total) next[form + '_PagingMove'] = ['  >   ']
  }
  return { next, city, first }
}






function address(line, city) {
  const placeholder = /\b(?:UNKNOWN|NONE|TBD|N\/A|UNASSIGNED|UNAVAILABLE|UNNAMED|NOT ASSIGNED|NO ADDRESS|VACANT|NULL|UNDETERMINED|UNDEFINED|PENDING|NO SITUS|NO STREET|NOT AVAILABLE|NOT APPLICABLE|NOT PROVIDED|N A|PO BOX|P O BOX)\b/
  line = line.toUpperCase().replace(/\./g,'')
  city = city.toUpperCase()
  if (placeholder.test(line+' '+city) || !/^[A-Z][A-Z '-]*$/.test(city))
    throw Error('Missing property address')
  const unit = /\s+(?:(?:UNIT|STE|SUITE|APT)\s+|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  const parts = (unit ? line.slice(0,unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = s => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(parts[0]) ? parts.shift() : null
  const post = dir(parts.at(-1)) ? parts.pop() : null
  const suffix = {ST:'St',AVE:'Ave',BLVD:'Blvd',CIR:'Cir',CT:'Ct',DR:'Dr',HWY:'Hwy',LN:'Ln',PL:'Pl',
    PKWY:'Pkwy',RD:'Rd',TER:'Ter',TERR:'Ter',TRL:'Trl',WAY:'Way',SQ:'Sq',CV:'Cv',XING:'Xing',
    PLZ:'Plz',LOOP:'Loop',RUN:'Run',PT:'Pt',TRCE:'Trce',EXPY:'Expy',PASS:'Pass',PATH:'Path',BND:'Bnd',
    RDG:'Rdg',DRIVE:'Dr',COURT:'Ct',LANE:'Ln',AVENUE:'Ave',ROAD:'Rd',STREET:'St',TERRACE:'Ter'}[parts.at(-1)]
  if (suffix) parts.pop()
  const name=parts.join(' ')
  if (!/^[1-9]\d*[A-Z]?$/.test(street_number) || !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
      !/[A-Z]/.test(name) || /\b(?:APT|STE|UNIT|SUITE|LOT|BLDG|AND|\d+)\b/.test(name) || parts.some(dir))
    throw invalidSourceRecord;
  return {street_number,street_name:name,street_pre_directional_text:pre,street_post_directional_text:post,
    street_suffix_type:suffix || null,unit_identifier:unit?.[1] || null,route_number:null,
    city_name:city, county_name:'Oklahoma',state_code:'OK',country_code:'US',postal_code:null,plus_four_postal_code:null}
}

function amount(v) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) throw Error('Invalid amount: '+v)
  return Number(v.replace(/[$,]/g,''))
}
function rows($, heading) {
  const table = $('table').filter((_,t)=>tidy($(t).find('thead').text()).includes(heading))
  if (table.length !== 1) throw Error('Unexpected table: '+heading)
  return table.find('tbody tr').toArray().filter(tr=>!$(tr).find('form').length)
    .map(tr=>({values:cells($,tr),row:$(tr)}))
}

async function mapPreparedRecord({input,readCapture,writeJson,writeRelationship}) {
  const captures = input.captures.captures
  const pending=[]
  const link = (type,from,to)=>from==='property' ? pending.push({type,from,to,name:'rel_'+from+'_'+to}) : writeRelationship({type,from,to,name:'rel_'+from+'_'+to})
  async function emit(type,name,data,...sources) {
    await writeJson(name,data)
    for (const src of sources) await link(type+'_has_source_http_request',name,'request_'+src)
  }
  async function page(name,path,query) {
    const requests = captures.filter(c=>c.name===name)
    const req = requests[0]?.request
    const q = req?.multiValueQueryString
    if (requests.length!==1 || req.method!=='GET' || req.url!==root+path || !q ||
        Object.keys(q).length!==Object.keys(query).length ||
        Object.keys(query).some(k=>JSON.stringify(q[k])!==JSON.stringify(query[k])))
      throw Error('Inconsistent evidence: '+name)
    const key = 'request_'+name.replace('-','_')
    await writeJson(key,req)
    await link('source_http_request_has_source_document',key,input.capture_documents[name])
    return load(await readCapture(name))
  }

  const id = captures.find(c=>c.name==='account')?.request?.multiValueQueryString?.accountno?.[0]
  if (!/^R\d{9}$/.test(id)) throw invalidSourceRecord;
  const record = confirm(await page('account','RealAccountConfirm.asp',{accountno:[id]}),id)
  const totals={}, valuations=[], sales=[]
  let next={}, $, state
  for(let n=1; ; n++){
    const card = await page('detail-'+n,'AN-R.asp',{PropertyID:[record.key],...next})
    const detail = inspect(card,id,record,n,totals)
    if (n===1) { $=card; state=detail }
    if (detail.city!==state.city || detail.first[1]!==state.first[1]) throw Error('Conflicting property details')
    const source = 'detail_'+n
    if(n<=totals.fpdbr_24){
      const values=rows(card,'Value History')
      if (!values.length) throw Error('Empty assessment page')
      for(const {values:v} of values){
        if(!/^(19|20)\d\d$/.test(v[0]) || valuations.some(t=>t.year===+v[0])) throw invalidSourceRecord;
        valuations.push({year:+v[0],v,source})
      }
    }
    if(n<=totals.fpdbr_13){
      for(const {values:v,row} of rows(card,'Property Deed Transaction History')){
        if(v.length===1 && /no records/i.test(v[0])) continue
        if(v.length!==8) throw Error('Malformed deed row')
        const [when,,kind,book,leaf,price,grantor,grantee]=v
        const instrument = /field_DocumentNumberID=([A-Za-z0-9-]+)'/.exec(row.find('input[name="loc13"]').attr('onclick'))?.[1]
        if(when==='11/11/1911' && !grantor && /^0+$/.test(leaf) && amount(price)===0) continue
        const parts=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(when)
        if(!parts) throw Error('Missing deed date')
        const date=parts[3]+'-'+parts[1].padStart(2,'0')+'-'+parts[2].padStart(2,'0')
        if(new Date(date).toISOString().slice(0,10)!==date || /^(1899-12-30|1900-01-01|1911-11-11)$/.test(date))
          throw invalidSourceRecord;
        for(const a of row.find('a[href*="field_BookPageID"]').toArray()){
          const url = card(a).attr('href')
          if(!url.endsWith('field_BookPageID_DOT_Volume='+book+'&field_BookPageID_DOT_Page='+leaf)) throw Error('Book/page conflict')
        }
        if(instrument && sales.some(s=>s.deed.instrument_number===instrument)) throw invalidSourceRecord;
        const deed={book:book||undefined,page:leaf||undefined,instrument_number:instrument}
        if(/^0+$/.test(leaf) && !instrument) { delete deed.book; delete deed.page }
        sales.push({date,kind,grantor,grantee,deed,source,price:price && price!=='$'?amount(price):null})
      }
    }
    next=detail.next
    if(!Object.keys(next).length){
      break
    }
  }
  const field = label => {
    const matches = $('td').filter((_,td)=>tidy($(td).text()).startsWith(label))
    if (matches.length!==1) throw Error('Ambiguous '+label)
    return matches.first()
  }
  const legal = tidy(field('This is not an official legal description').text()).split(/transfer deeds\s*:\s*/i)[1]
  const section=/^Sect (\d+)-T(\d+[NS])-R(\d+[EW])/.exec(tidy(field('Sect ').text()))
  const subdivision=/^(.*?) Block (\S+) Lot (\S+)$/.exec(tidy($('a[href^="SubdivisionSearch.asp"]').text()))
  const realCode=v=>v && !/^0+$/.test(v)?v:null
  const location={section:section?.[1]||null,township:section?.[2]||null,range:section?.[3]||null,
    block:realCode(subdivision?.[2]), lot:realCode(subdivision?.[3])}
  const property={parcel_identifier:id,property_type:'LandParcel',property_legal_description_text:legal || null}
  if (subdivision && !/^UNPLTD\b/.test(subdivision[1])) property.subdivision=subdivision[1]
  const use=state.first[1].replace(/^Type: /,'')
  if (['Residential','Commercial','Agricultural','Industrial'].includes(use)) property.property_usage_type=use
  const buildings=rows($,'Vacant/Improved Land').map(r=>r.values)
  if (buildings.length===1) {
    const [,,status,description,built]=buildings[0]
    if(status==='Improved') property.build_status='Improved'
    if(status==='Vacant') property.build_status='VacantLand'
    if(/^\d{4}$/.test(built) && +built>1600 && +built<=new Date().getUTCFullYear()+1) property.property_structure_built_year=+built
    if(/^Townhouse\b/.test(description)) property.structure_form='TownhouseRowhouse'
  }
  await emit('normalized_address','normalized_address',address(record.street,state.city),'account','detail_1')
  await link('property_has_address','property','normalized_address')
  await emit('location','location',location,'detail_1')
  await link('property_has_location','property','location')
  await emit('file','file',{name:'Oklahoma County real account '+id,original_url:root+'AN-R.asp?PropertyID='+record.key},'detail_1')
  await link('property_has_file','property','file')

  await emit('parcel','parcel',{parcel_identifier:id},'account','detail_1')
  await link('property_has_parcel','property','parcel')
  const acres=/^([\d,.]+) Acres$/.exec(tidy(field('Land Size:').next('td').text()))
  if(acres && amount(acres[1])>0){
    const lot={"lot_type": null, "lot_length_feet": null, "lot_width_feet": null, "lot_area_sqft": null, "landscaping_features": null, "view": null, "fencing_type": null, "fence_height": null, "fence_length": null, "driveway_material": null, "driveway_condition": null, "lot_condition_issues": null}
    lot.lot_size_acre=amount(acres[1])
    lot.lot_type=lot.lot_size_acre>0.25?'GreaterThanOneQuarterAcre':'LessThanOrEqualToOneQuarterAcre'
    await emit('lot','lot',lot,'detail_1')
    await link('property_has_lot','property','lot')
  }
  const improved=buildings.filter(v=>v[2]==='Improved')
  if (captures.length!==1+Math.max(...Object.values(totals))+improved.length)
    throw invalidSourceRecord;
  const propertySources=['account','detail_1']
  const indexes=new Map()
  for(const [i,b] of improved.entries()){
    const seq=b[1], source='building_'+seq
    const href='BLDG_Detail.asp?PropertyID='+record.key+'&BuildingSequence='+seq
    if(!/^[1-9]\d*$/.test(seq) || $('a[href="'+href+'"]').length!==1 || improved.filter(v=>v[1]===seq).length!==1)
      throw Error('Ambiguous building link')
    const card=await page('building-'+seq,'BLDG_Detail.asp',{PropertyID:[record.key],BuildingSequence:[seq]})
    const table=card('tr').toArray().map(r=>cells(card,r))
    function get(label){
      const rows=table.filter(v=>v[0]===label && v.length<=3)
      if(rows.length!==1) throw invalidSourceRecord;
      return rows[0][1]
    }
    for(const [k,v] of [['Account #:',id],['Building #:',seq],['Built As:',b[3]],['Year Built:',b[4]],
                         ['Square Feet:',b[5]],['# of Stories:',b[6]]])
      if(get(k)!==v) throw Error('Building conflict '+k)
    const details=table.filter(v=>v.length===6 && /^R/.test(v[0]))
    const features=table.filter(v=>v.length===5 && /^R/.test(v[0]))
    if(features.some(v=>v[0]!==id) || details.some(v=>v[0]!==id || v[1]!==seq)) throw invalidSourceRecord;
    const units=get('# of Res Units:')
    if(buildings.length===1 && /^[1-9]\d*$/.test(units) && ['','0'].includes(get('# of Comm Units:')) && !/clubhouse/i.test(b[3])){
      property.number_of_units=+units
      if(+units<=4) property.number_of_units_type=['One','Two','Three','Four'][+units-1]
      propertySources.push(source)
    }
    const structure={
      "architectural_style_type": null,
      "attachment_type": null,
      "exterior_wall_material_primary": null,
      "exterior_wall_material_secondary": null,
      "exterior_wall_condition": null,
      "exterior_wall_insulation_type": null,
      "flooring_material_primary": null,
      "flooring_material_secondary": null,
      "subfloor_material": null,
      "flooring_condition": null,
      "interior_wall_structure_material": null,
      "interior_wall_surface_material_primary": null,
      "interior_wall_surface_material_secondary": null,
      "interior_wall_finish_primary": null,
      "interior_wall_finish_secondary": null,
      "interior_wall_condition": null,
      "roof_covering_material": null,
      "roof_underlayment_type": null,
      "roof_structure_material": null,
      "roof_design_type": null,
      "roof_condition": null,
      "roof_age_years": null,
      "gutters_material": null,
      "gutters_condition": null,
      "roof_material_type": null,
      "foundation_type": null,
      "foundation_material": null,
      "foundation_waterproofing": null,
      "foundation_condition": null,
      "ceiling_structure_material": null,
      "ceiling_surface_material": null,
      "ceiling_insulation_type": null,
      "ceiling_height_average": null,
      "ceiling_condition": null,
      "exterior_door_material": null,
      "interior_door_material": null,
      "window_frame_material": null,
      "window_glazing_type": null,
      "window_operation_type": null,
      "window_screen_material": null,
      "primary_framing_material": null,
      "secondary_framing_material": null,
      "structural_damage_indicators": null
    }
    structure.number_of_buildings=improved.length
    const stories=/^(\d+(?:\.\d+)?) Stories$/.exec(b[6])
    if(stories) structure.number_of_stories=+stories[1]
    if(/^Ranch\b/.test(b[3])) structure.architectural_style_type='Ranch'
    const roof=get('Roof Type:')
    if(['Hip','Gable','Flat'].includes(roof)) structure.roof_design_type=roof
    if(['Hip/Gable','Gable/Hip'].includes(roof)) structure.roof_design_type='Combination'
    if(get('Roof Cover:')==='Composition Shingle') structure.roof_material_type='Composition'
    if(get('Bldg Interior:')==='Drywall') structure.interior_wall_surface_material_primary='Drywall'
    if(get('Foundation Desc:')==='Slab' && !features.some(v=>v[1].startsWith('Bsmt'))) structure.foundation_type='Slab on Grade'
    const area=code=>features.filter(v=>v[1]===code).reduce((n,v)=>n+amount(v[3]),0)
    if(area('BsmtFin')) structure.finished_basement_area=area('BsmtFin')
    if(area('GLA') && get('Percent Heated:')==='100' && !/clubhouse/i.test(b[3])){
      structure.finished_base_area=area('GLA')
      if(area('GLA2')) structure.finished_upper_story_area=area('GLA2')
    }
    const key='structure_'+i
    await emit('structure',key,structure,'detail_1',source)
    if(improved.length===1) await link('property_has_structure','property',key)
    async function layout(type,fields={},parent){
      const index=(indexes.get(type)||0)+1
      indexes.set(type,index)
      const item={
      "space_type": null,
      "space_type_index": null,
      "flooring_material_type": null,
      "size_square_feet": null,
      "has_windows": null,
      "window_design_type": null,
      "window_material_type": null,
      "window_treatment_type": null,
      "is_finished": null,
      "furnished": null,
      "paint_condition": null,
      "flooring_wear": null,
      "clutter_level": null,
      "visible_damage": null,
      "countertop_material": null,
      "cabinet_style": null,
      "fixture_finish_quality": null,
      "design_style": null,
      "natural_light_quality": null,
      "decor_elements": null,
      "pool_type": null,
      "pool_equipment": null,
      "spa_type": null,
      "safety_features": null,
      "view_type": null,
      "lighting_features": null,
      "condition_issues": null,
      "is_exterior": null,
      "pool_condition": null,
      "pool_surface_type": null,
      "pool_water_quality": null
    }
      const name='layout_'+type.toLowerCase().replace(/[^a-zA-Z]/g,'')+'_'+index
      Object.assign(item,{is_finished:true,is_exterior:false,space_type:type,space_type_index:String(index),building_number:+seq},fields)
      await emit('layout',name,item,source)
      await link('property_has_layout','property',name)
      if(parent) await link('layout_has_layout',parent,name)
      return name
    }
    const facts={}
    if(property.property_structure_built_year) facts.built_year=property.property_structure_built_year
    const gla=area('GLA')+area('GLA2')+area('GLA3')
    if(gla && gla===amount(b[5]) && get('Percent Heated:')==='100' && !/clubhouse/i.test(b[3])){
      facts.livable_area_sq_ft=gla
      facts.heated_area_sq_ft=gla
    }
    // A layout requires explicit finish and interior/exterior booleans.
    // Restrict it to heated GLA and its enumerated rooms, or explicitly finished basement space.
    const building=facts.heated_area_sq_ft ? await layout('Living Area',facts) : null
    if(building) await link('layout_has_structure',building,key)
    if(get('HVAC Type:')==='Central Air to Air'){
      const utility={
      "cooling_system_type": null,
      "heating_system_type": null,
      "public_utility_type": null,
      "sewer_type": null,
      "water_source_type": null,
      "plumbing_system_type": null,
      "plumbing_system_type_other_description": null,
      "electrical_panel_capacity": null,
      "electrical_wiring_type": null,
      "hvac_condensing_unit_present": null,
      "electrical_wiring_type_other_description": null,
      "solar_panel_type": null,
      "solar_panel_type_other_description": null,
      "smart_home_features": null,
      "smart_home_features_other_description": null,
      "hvac_unit_condition": null,
      "hvac_unit_issues": null
    }
      utility.cooling_system_type='CentralAir'
      await emit('utility','utility_'+i,utility,source)
      if(building) await link('layout_has_utility',building,'utility_'+i)
      if(improved.length===1) await link('property_has_utility','property','utility_'+i)
    }
    const bedrooms=/^# of units \((\d+)\) with (\d+) Bedrooms?$/.exec(get('# of Units w/Bedrooms:'))
    const baths=/^\((\d+)\)-Full, \((\d+)\)-3\/4, \((\d+)\)-half$/i.exec(get('# of Baths:'))
    async function rooms(type,n){
      if(!building) return
      if(n>250) throw Error('Check room count')
      for(let j=0;j<n;j++) await layout(type,{},building)
    }
    if(bedrooms && bedrooms[1]===units) await rooms('Bedroom',+units * +bedrooms[2])
    if(baths){
      await rooms('Full Bathroom',+baths[1])
      await rooms('Three-Quarter Bathroom',+baths[2])
      await rooms('Half Bathroom / Powder Room',+baths[3])
    }
    if(area('BsmtFin')) await layout('Basement',{size_square_feet:area('BsmtFin')})
  }
  await emit('property','property',property,...propertySources)
  const companies=new Map()
  async function company(name,source){
    if (!/\b(?:INC|LLC|CORP|LTD|COMPANY|CORPORATION)\.?$/.test(name) || /\b(?:TRUST|TRS|ET AL)\b|;|\b(?:INC|LLC|CORP) .+\b(?:INC|LLC|CORP)$/.test(name)) return
    if(!companies.has(name)){
      const key='company_'+companies.size
      companies.set(name,{key,sources:new Set()})
      await writeJson(key,{name,sunbiz_document_number:null})
    }
    const {key,sources}=companies.get(name)
    if(!sources.has(source)){
      await link('company_has_source_http_request',key,'request_'+source)
      sources.add(source)
    }
    return key
  }
  for(const n of [1,2,3]){
    const name=tidy(field('Owner Name '+n+':').next('td').text())
    const key=await company(name,'detail_1')
    if(key) await link('company_has_property',key,'property')
  }

  const currentYear=Math.max(...valuations.map(t=>t.year))
  const land=tidy(field('Land Value:').text()).replace(/^Land Value:\s*/,'')
  for (const {year,v,source} of valuations){
    const tax={tax_year:year,property_building_amount:null,monthly_tax_amount:null,period_start_date:null,period_end_date:null}
    // Net Assessed is the final base after exemptions. Est. Tax is explicitly not an actual bill.
    for(const [i,k] of [[1,'property_market_value_amount'],[3,'property_assessed_value_amount'],
      [4,'property_exemption_amount'],[5,'property_taxable_value_amount'],[6,'millage_rate']]){
      if(v[i]) tax[k]=i===5 && v[i].startsWith('-') ? -amount(v[i].slice(1)) : amount(v[i])
    }
    if(v[3] && v[4] && v[5] && Math.abs(amount(v[3])-amount(v[4])-tax.property_taxable_value_amount)>0.01) throw invalidSourceRecord;
    // Older rolls sometimes subtract a homestead amount from a zero assessment.
    // The schema excludes a negative taxable base. Keep the signed value in the capture.
    if(tax.property_taxable_value_amount<0) delete tax.property_taxable_value_amount
    if (year===currentYear && land) tax.property_land_amount=amount(land)
    if(tax.property_market_value_amount==null && tax.property_assessed_value_amount==null) throw invalidSourceRecord;
    const key='tax_'+year
    await emit('tax',key,tax,source)
    await link('property_has_tax','property',key)

  }

  const oldest=Math.min(...valuations.map(t=>t.year))
  const parent=tidy(field('Parent Acct:').next('td').text())
  for(const [i,s] of sales.entries()){
    const key='sales_history_'+i
    const facts={ownership_transfer_date:s.date}
    // On a split account, earlier deeds may convey the entire parent tract.
    if(s.price>0 && /^(Deeds|Historical)$/.test(s.kind) && !(parent && +s.date.slice(0,4)<oldest))
      facts.purchase_price_amount=s.price
    await emit('sales_history',key,facts,s.source)
    await link('property_has_sales_history','property',key)
    if(s.deed.book || s.deed.page || s.deed.instrument_number){
      await emit('deed','deed_'+i,s.deed,s.source)
      await link('sales_history_has_deed',key,'deed_'+i)
    }
    for(const party of new Set([s.grantor,s.grantee])){
      const target=await company(party,s.source)
      if(target) await link('sales_history_has_company',key,target)
    }
  }


  for(const edge of pending) await writeRelationship(edge)
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
