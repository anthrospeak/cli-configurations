const base = 'https://taxcama.dconc.gov/camapwa/'
function parcel(summary, selector, id) {
  function label(name) {
    const matches = [...summary.matchAll(new RegExp('id="ctl00_PageHeader1_' + name + '"[^>]*>([^<]*)<', 'g'))]
    if (matches.length !== 1) throw Error('Missing or ambiguous parcel ' + name)
    return matches[0][1].trim()
  }
  const keys = [...summary.matchAll(/href="DeedDetails\.aspx\?PARCELPK=(\d+)"/g)]
  const reid = label('ReidLabelInfo')
  const pin = label('PinLabelInfo').replace(/-/g,'')
  const year = label('TaxYear')
  if (!summary.includes('Durham County Real Property Data') || !/^[1-9]\d{0,8}$/.test(reid) ||
      !/^\d{10}(?:\d{3})?$/.test(pin) || keys.length !== 1 || !/^20\d\d$/.test(year) ||
      (selector === 'PIN' ? pin : reid) !== id)
    throw invalidSourceRecord;
  return {reid,pin,year:Number(year),pk:keys[0][1],street:label('LocationAddressLabelInfo')}
}
function card(text, s) {
  const rows = [...text.matchAll(/^\s*var header = (\{.*\});\s*$/gm)]
  if (rows.length !== 1) throw invalidSourceRecord;
  const p = JSON.parse(rows[0][1])
  const street = [p.PhyaddrStrNum,p.PhyaddrDirPfx,p.PhyaddrStr,p.PhyaddrStrType,p.PhyaddrStrSfx].filter(Boolean).join(' ')
  if (p.IsPending !== false || p.Reid !== s.reid || p.Pin !== p.PinMap+p.PinBlock+p.PinLot ||
      (p.PinExt === '000' ? p.Pin : p.Pin+p.PinExt) !== s.pin || String(p.ParcelPk) !== s.pk ||
      !p.PhyaddrStr || !p.PhyaddrCity || !p.PhyaddrZip || p.PhyaddrState !== 'NC' ||
      p.LocationAddr !== s.street || street !== s.street || p.PhyaddrStrMisc)
    throw invalidSourceRecord;
  return p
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

function extract(text,pattern) {
  const rows = [...text.matchAll(pattern)]
  if (rows.length !== 1) throw invalidSourceRecord;
  return JSON.parse(rows[0][1])
}
async function context(h) {
  const g = await graph(h,'prc')
  const {link,entity,key,requests} = g
  const summary = requests.get('summary'), prc = requests.get('prc')
  const q = summary?.multiValueQueryString
  const selector = Object.keys(q || {}).join()
  const id = q?.[selector]?.[0]
  if (requests.size !== 2 || summary?.url !== base+'PropertySummary.aspx' || summary.method !== 'GET' ||
      !['PIN','REID'].includes(selector) || q[selector].length !== 1 ||
      prc?.url !== base+'PrintPRC.aspx' || prc.method !== 'GET') throw invalidSourceRecord;
  const body = await h.readCapture('summary')
  const s = parcel(body,selector,id)
  if (prc.multiValueQueryString?.PARCELPK?.join() !== s.pk) throw Error('Wrong print card')
  const text = await h.readCapture('prc')
  const p = card(text,s)
  const cards = extract(text,/^\s*var sections = \{Buildings:(\[.*\]),\s*Header:/gm)
  const header = extract(text,/^\s*var sections = \{Buildings:.*,\s*Header: (\{.*\}) \}\s*;?\s*$/gm)
  if (JSON.stringify(header) !== JSON.stringify(p) || cards.length !== p.NumBuildings ||
      cards.some(c => c.IsSectioned || c.Building?.Reid !== p.Reid || c.Building.ParcelPk !== p.ParcelPk ||
        clean(c.Building.BldgAddr) !== clean(p.LocationAddr)))
    throw Error('Conflicting card or building')
  const b = cards.length === 1 ? cards[0].Building : null
  const addr = address(p.PhyaddrStrNum,p.PhyaddrDirPfx,p.PhyaddrStr,p.PhyaddrStrType,p.PhyaddrStrSfx,null,
    p.PhyaddrCity,p.PhyaddrState,p.PhyaddrZip,p.PhyaddrPlus)
  if (/\b(?:UNIT|APT|STE|SUITE)\b|#/.test(p.PhyaddrStr) || !/^[A-Z]+$/.test(p.PhyaddrStrType))
    throw invalidSourceRecord;
  await entity('normalized_address',addr)
  await link('normalized_address_has_source_http_request','normalized_address',key('summary'))
  const data = {parcel_identifier:p.Reid,property_legal_description_text:p.PropertyDescr || null,
    property_type:cards.length?'Building':'LandParcel',zoning:p.Zoning || null}
  if (/^(VAC )?RES\//.test(p.LandClass)) data.property_usage_type='Residential'
  if (b) {
    if (b.Units > 0) data.number_of_units = b.Units
    if (/^[12]\d{3}$/.test(b.YearBuilt)) data.property_structure_built_year = b.YearBuilt
    if (/^[12]\d{3}$/.test(b.EffYear)) data.property_effective_built_year = Number(b.EffYear)
    if (b.IncompleteCode === '100') data.build_status = 'Improved'
  }
  await entity('property',data)
  await link('property_has_source_http_request','property',key('summary'))
  await link('property_has_address','property','normalized_address')
  await entity('location',location(p.PropertyDescr))
  await link('property_has_location','property','location')
  await entity('file',{name:'Durham property card '+p.Reid,original_url:base+'PrintPRC.aspx?PARCELPK='+s.pk})
  await link('property_has_file','property','file')
  return {...g,p,b,s,text,body}
}

function dateOf(value) {
  const date = value?.slice(0,10)
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || date <= '1900-01-01' ||
      new Date(date).toISOString().slice(0,10) !== date) throw invalidSourceRecord;
  return date
}
function transfers({text,p}) {
  const deeds = extract(text,/^\s*var deeds = (\[.*\]);\s*$/gm)
  const current = deeds.filter(d => d.Status === 'C')
  if (current.length !== 1 || current[0].Book !== p.DeedBook || current[0].Page !== p.DeedPage ||
      current[0].DeedDate !== p.DeedDate || clean(current[0].OwnerName.replace(/\s*\/\s*/g,';')) !== clean(p.PropertyOwner))
    throw Error('Unconfirmed current deed')
  const rows = []
  for (const [i,d] of deeds.entries()) {
    if (d.Reid !== p.Reid || d.Seq !== i || !Number.isFinite(d.SalePrice) || d.SalePrice < 0)
      throw Error('Invalid ownership history')
    // Conversion dates describe the system migration, not an ownership change.
    if (['CONVERT-CO/EFFECTIVE','SPL-SPLIT-PARCEL(S)'].includes(d.DeedType)) continue
    if (!['WAR-WARRANTY-DEED','EST-ESTATES','QCD-QUIT-CLAIM-DEED',
          'TRD-TRUSTEES-DEED','NWR-NON-WARRANT-DEED','DEED-MIGRATION-DEED'].includes(d.DeedType))
      throw invalidSourceRecord;
    const date = dateOf(d.DeedDate)
    const [year,month,day] = date.split('-')
    if (d.DeedDateString !== Number(month)+'/'+Number(day)+'/'+year ||
        rows.some(r => r.deed.Book === d.Book && r.deed.Page === d.Page && r.date === date))
      throw invalidSourceRecord;
    rows.push({date,price:d.SalePrice || null,deed:d})
  }
  for (const prefix of ['PkgSale','LandSale']) {
    const value = p[prefix+'Date'], price = p[prefix+'Price']
    if (!price && value === '0001-01-01T00:00:00') continue
    const date = dateOf(value)
    const matches = rows.filter(t => t.date === date)
    if (matches.length > 1 || !Number.isFinite(price) || price < 0) throw invalidSourceRecord;
    if (!matches.length) rows.push({date,price:price || null})
    else if (price && matches[0].price && matches[0].price !== price) throw invalidSourceRecord;
    else if (price) matches[0].price = price
  }
  return rows.sort((a,b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0)
}

async function ownership(ctx) {
  const {p,entity,link} = ctx
  const people = new Map()
  async function party(raw) {
    const label = clean(raw)
    if (people.has(label)) return people.get(label)
    let type, data
    if (/\b(?:LLC|INC|COMPANY|CORP|TRUST|LTD|BANK)$/.test(label)) {
      type='company'
      data={name:label,sunbiz_document_number:null}
    } else {
      const trustee = /^([A-Z'-]+) ([A-Z'-]+) ([A-Z'-]+) TRUSTEE$/.exec(label)
      const m = /^([A-Z '-]+), *([A-Z'-]+)(?: ([A-Z '.-]+?))?(?: (JR|SR|II|III|IV))?$/.exec(label)
      if (!m && !trustee) return
      type='person'
      data={first_name:title(m ? m[2] : trustee[1]),middle_name:title(m ? m[3] : trustee[2]),
        last_name:title(m ? m[1] : trustee[3]),suffix_name:({JR:'Jr.',SR:'Sr.',II:'II',III:'III',IV:'IV'})[m?.[4]] || null,
        prefix_name:null,birth_date:null,us_citizenship_status:null,veteran_status:null}
    }
    const name=await entity(type,data,type+'_'+people.size)
    people.set(label,{type,name})
    return {type,name}
  }
  // A distinct owner mailing node never supplies property fields.
  const a=/^(\d+(?:-[A-Z])?) ([A-Z '-]+) (ST|AVE|RD|CT|LN|DR|PL|BLVD|WAY|CIR)$/.exec(clean(p.OwnerMail1))
  let mail
  if (a && !p.OwnerMail2 && !p.OwnerMail3 && p.OwnerMailCity && p.OwnerMailState==='NC' &&
      /^2[78]\d{3}$/.test(p.OwnerMailZip) && (!p.OwnerMailPlus4 || /^\d{4}$/.test(p.OwnerMailPlus4))) {
    mail=await entity('normalized_address',{
      street_number:a[1],street_name:a[2],street_suffix_type:title(a[3]),unit_identifier:null,route_number:null,
      street_pre_directional_text:null,street_post_directional_text:null,city_name:clean(p.OwnerMailCity),
      postal_code:p.OwnerMailZip,plus_four_postal_code:p.OwnerMailPlus4 || null,state_code:p.OwnerMailState,country_code:'US'
    },'normalized_address_mail')
  }
  for (const raw of p.PropertyOwner.split(';')) {
    const owner=await party(raw)
    if (!owner) throw Error('Unresolved owner')
    await link(owner.type+'_has_property',owner.name,'property')
    if (mail) await link(owner.type+'_has_mailing_address',owner.name,mail)
  }
  for (const [i,t] of transfers(ctx).entries()) {
    const sale=await entity('sales_history',{ownership_transfer_date:t.date,purchase_price_amount:t.price ?? undefined},'sales_history_'+i)
    await link('property_has_sales_history','property',sale)
    if (!t.deed) continue
    const d=t.deed
    if (d.Book && d.Page) {
      const type={'WAR-WARRANTY-DEED':'Warranty Deed','QCD-QUIT-CLAIM-DEED':'Quitclaim Deed'}[d.DeedType]
      const deed=await entity('deed',{book:d.Book,page:d.Page,deed_type:type || 'Miscellaneous'},'deed_'+i)
      await link('sales_history_has_deed',sale,deed)
    }
    for (const raw of d.OwnerName.split('/')) {
      const who=await party(raw)
      if (who) await link('sales_history_has_'+who.type,sale,who.name)
    }
  }
}

const blanks = keys => Object.fromEntries(keys.split(' ').map(k => [k,null]))
async function building({p,b,entity,link}) {
  if (!p.NumBuildings) return
  if (!b || b.BldgType !== 'RESIDENTIAL' || b.IncompleteCode !== '100' ||
      !(b.HeatedArea > 0) || b.HeatedArea !== p.HeatedArea || b.TotalBldgValue !== p.TotalBldgValueAssessed ||
      Number(b.Additions) !== b.BuildingAdditionList.length) throw Error('Expected one complete residential card')
  let count=0
  async function space(type,finished,exterior,area=null,extra={}) {
    const name=await entity('layout',{
      ...blanks('flooring_material_type has_windows window_design_type window_material_type window_treatment_type furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues pool_condition pool_surface_type pool_water_quality'),
      space_type:type,space_type_index:String(++count),building_number:b.BldgCard,is_finished:finished,
      is_exterior:exterior,size_square_feet:area,...extra,
    },count===1?'layout':'layout_'+count)
    await link('property_has_layout','property',name)
    if (count>1) await link('layout_has_layout','layout',name)
  }
  await space('Building',true,false,null,{heated_area_sq_ft:b.HeatedArea,built_year:b.YearBuilt})
  for (const [n,type] of [[b.Bedrooms,'Bedroom'],[b.BathFull,'Full Bathroom'],[b.BathHalf,'Half Bathroom / Powder Room']]) {
    if (!Number.isInteger(n) || n<0 || n>50) throw Error('Invalid room count')
    for (let i=0;i<n;i++) await space(type,true,false)
  }
  // The schema requires a finish status. Omit additions without a confirmed status.
  const types={
    'Unfinished Basement':['Basement',false,false],
    'Attic Unfinished':['Attic',false,false],
    'Unfinished Upper Level':['Second Floor',false,false]
  }
  let upper=0, basement=0
  for (const a of b.BuildingAdditionList) {
    if (a.Reid!==p.Reid || a.BldgCard!==b.BldgCard || !(a.Area>0)) throw invalidSourceRecord;
    const second=/^Res .* 2Nd Flr\b/.test(a.BmaType)
    const spec=second ? ['Second Floor',true,false] : types[a.BmaType]
    if (!spec || (a.BmaType==='Unfinished Upper Level' && a.BmaLevel!=='2')) continue
    if (second) upper+=a.Area
    if (a.BmaType==='Unfinished Basement') basement+=a.Area
    await space(...spec,a.Area)
  }
  await entity('structure',{
    ...blanks('attachment_type exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'),
    number_of_stories:Number(b.StoryHeight) || null,number_of_buildings:p.NumBuildings,
    architectural_style_type:b.Style==='RAN-RANCH'?'Ranch':null,
    exterior_wall_material_primary:b.Exterior==='02-BRICK'?'Brick':null,
    foundation_type:b.Foundation==='04-P-FOOTING/CRWL-SP'?'Crawl Space':
      b.Foundation==='06-BASEMENT' && basement===b.TotalGrossArea?'Full Basement':null,
    finished_base_area:b.TotalGrossArea+upper===b.HeatedArea?b.TotalGrossArea:null,
    finished_upper_story_area:upper || null,unfinished_basement_area:basement || null,
  })
  await entity('utility',{
    ...blanks('cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues'),
    plumbing_fixture_count:b.TotalFixtures,
  })
  for (const name of ['structure','utility']) {
    await link('property_has_'+name,'property',name)
    await link('layout_has_'+name,'layout',name)
  }
}

async function mapPreparedRecord(h) {
  const ctx=await context(h)
  const {p,s,b,link,key,entity,body,text}=ctx
  await entity('parcel',{parcel_identifier:p.Reid})
  await link('property_has_parcel','property','parcel')
  if (p.Acreage>0) {
    await entity('lot',{
      lot_size_acre:p.Acreage,lot_area_sqft:Math.round(p.Acreage*43560),
      lot_type:p.Acreage>0.25?'GreaterThanOneQuarterAcre':'LessThanOrEqualToOneQuarterAcre',
      ...blanks('lot_length_feet lot_width_feet landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues'),
    })
    await link('property_has_lot','property','lot')
  }
  await ownership(ctx)
  await building(ctx)
  const lines=extract(text,/^\s*var landlines = \{Landlines: (\[.*?\]),/gm)
  // The total building assessment already includes the accessory structures.
  const other = extract(text,/^\s*var outbuildings = \{ Outbuildings:(\[.*?\]),/gm)
  if (other.some(o => o.Reid !== p.Reid || !Number.isFinite(o.ObValue) || o.ObValue < 0) ||
      other.reduce((v,o) => v + o.ObValue, 0) !== p.OutBuildingValue)
    throw Error('Conflicting outbuilding schedule')
  if (!lines.length || lines.some(l=>l.Reid!==p.Reid || l.Zoning!==p.Zoning) ||
      lines.reduce((v,l)=>v+l.LandLineValue,0)!==p.TotalLandValueAssessed ||
      p.TotalLandValueAssessed+p.TotalBldgValueAssessed!==p.TotalPropValue) throw Error('Unsupported assessment breakdown')
  for (const [name,value] of [['TotalLandValueAssessed',p.TotalLandValueAssessed],['TotalBldgValueAssessed',p.TotalBldgValueAssessed-p.OutBuildingValue],['txtTotalPropValue',p.TotalTaxableValue]]) {
    const m=new RegExp('_'+name+'"[^>]*>(?:<b>)?([^<]*)<').exec(body)
    if (!m || !Number.isFinite(value) || Number(m[1].replace(/[$,]/g,''))!==value) throw Error('Conflicting summary '+name)
  }
  await entity('tax',{tax_year:s.year,property_assessed_value_amount:p.TotalPropValue,
    property_building_amount:p.TotalBldgValueAssessed,property_land_amount:p.TotalLandValueAssessed,
    property_taxable_value_amount:p.TotalTaxableValue,building_depreciated_value_amount:b?.TotalDepreciatedValue,
    building_replacement_cost_amount:b?.TotalAdjReplValue,monthly_tax_amount:null,period_start_date:null,period_end_date:null})
  await link('tax_has_source_http_request','tax',key('summary'))
  await link('property_has_tax','property','tax')
  const districts=[['Durham','County'],[p.City,'Municipal'],[p.FireDistrict,'Fire District'],[p.SpecDist,'Special District']]
  for (const [i,[name,type]] of districts.entries()) if (name) {
    const j=await entity('tax_jurisdiction',{jurisdiction_name:name,jurisdiction_type:type},'tax_jurisdiction_'+i)
    await link('tax_has_tax_jurisdiction','tax',j)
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
