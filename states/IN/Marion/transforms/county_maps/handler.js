// The assessor emits text PDFs with direct-length zlib page streams. Decode
// those streams only, skipping JPEGs, drawing images and embedded fonts.
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if (bytes[0] !== 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31) throw Error('Bad zlib header');
  let pos = 16;
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page');
    const i = pos >> 3, offset = pos & 7;
    pos += n;
    return ((bytes[i] | bytes[i+1] << 8 | bytes[i+2] << 16) >>> offset) & ((1 << n) - 1);
  }
  function tree(lengths) {
    const codes = [];
    let code = 0;
    for (let len = 1; len <= 15; len++) {
      const table = [];
      lengths.forEach((v,i) => { if (v === len) table[code++] = i; });
      codes[len] = table;
      code *= 2;
    }
    return () => {
      let n = 0;
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1);
        if (codes[i][n] !== undefined) return codes[i][n];
      }
      throw Error('Invalid PDF Huffman code');
    };
  }
  const out = [];
  function append(c) {
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized assessor page');
    out.push(c);
  }
  let final;
  do {
    final = bits(1);
    const type = bits(2);
    if (type === 3) throw Error('Reserved block type');
    if (!type) {
      pos = (pos + 7) & ~7;
      let n = bits(16);
      if (bits(16) !== 65535 - n) throw Error('Stored block length');
      while (n--) append(bits(8));
      continue;
    }
    let literal, distance;
    if (type === 1) {
      literal = tree(Array.from({length:288}, (_,i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
      distance = tree(Array(32).fill(5));
    } else {
      const nl = bits(5) + 257, nd = bits(5) + 1, nc = bits(4) + 4;
      const sizes = [];
      for (const i of [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15].slice(0,nc)) sizes[i] = bits(3);
      const symbol = tree(sizes), lengths = [];
      while (lengths.length < nl + nd) {
        const k = symbol();
        if (k < 16) lengths.push(k);
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7);
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length-1] : 0);
        }
      }
      literal = tree(lengths.slice(0,nl));
      distance = tree(lengths.slice(nl));
    }
    for (;;) {
      const k = literal();
      if (k === 256) break;
      if (k < 256) { append(k); continue; }
      if (k > 285) throw Error('Invalid length');
      const size = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258][k-257]
        + bits(k === 285 ? 0 : Math.max(0, ((k-257) >> 2) - 1));
      const d = distance(), extra = (d >> 1) - 1;
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra);
      for (let i = 0; i < size; i++) append(out[out.length - back]);
    }
  } while (!final);
  let a = 1, b = 0;
  for (const c of out) { a = (a+c)%65521; b = (b+a)%65521; }
  if (bytes.slice(-4).reduce((n,c) => n*256+c,0) !== b*65536+a) throw Error('Page checksum failed');
  return binary(out);
}

function binary(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i,i+4096));
  return s;
}

function pages(bytes) {
  const pdf = binary(bytes), result = [];
  // The desktop report uses a tiny recurring JPEG for a checked option.
  // Object numbers change by report. Match the image itself and ignore
  // unknown artwork, rather than interpreting every printed legend as true.
  const marked = new Set();
  for (const m of pdf.matchAll(/(\d+) 0 obj\s*<<[^>]*\/Subtype \/Image[^>]*\/Width 59 \/Height 59 \/Length (\d+) >>\s*stream\r?\n/g)) {
    let hash = 2166136261;
    for (const byte of bytes.slice(m.index+m[0].length,m.index+m[0].length+(+m[2]))) hash = Math.imul(hash ^ byte,16777619);
    if ((hash>>>0)===0xc73da549) marked.add(m[1]);
  }
  const streams = /<<\s*\/Length\s+(\d+)\s*\/Filter\s*\/FlateDecode\s*>>\s*stream\r?\n/g;
  for (const m of pdf.matchAll(streams)) {
    const start = m.index + m[0].length;
    if (+m[1] < 130) continue; // header/footer wrappers
    const text = inflate(bytes.slice(start, start + Number(m[1])));
    const cells = [];
    for (const t of text.matchAll(/(?:([\d.]+) ([\d.]+) Td )?\(((?:\\.|[^\\()])*)\)\s*Tj/g)) {
      const value = t[3].replace(/\\([()\\])/g, '$1').trim();
      if (value) cells.push({x:+t[1],y:+t[2],value});
    }
    cells.checked = [];
    for (const image of text.matchAll(/([\d.]+) ([\d.]+) cm \/Im(\d+) Do/g)) {
      if (marked.has(image[3])) cells.checked.push({x:+image[1],y:+image[2]});
    }
    result.push(cells);
  }
  if (!result.length || result.length !== (pdf.match(/\/Type\s*\/Page\b/g)||[]).length) throw Error('Incomplete assessor PDF');
  return result;
}

const clean = s => String(s ?? '').trim().replace(/\s+/g,' ');
const canon = s => clean(s).toUpperCase().replace(/\bAV\.?$/,'AVE').replace(/[.,\s]/g,'');
const numeric = s => Number(String(s).replace(/[$,]/g,''));

function address(street,city,state,zip) {
  const m = /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'\-]+?) (ST|AV|AVE|RD|PL|DR|BLVD|LN|CT|WAY|CIR|PKWY|TER|TRL|HWY|PIKE)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |SUITE |STE |UNIT |# ?)([A-Z0-9-]+))?$/.exec(clean(street).toUpperCase());
  const z = /^(?!00000)(\d{5})(?:-(\d{4}))?$/.exec(zip);
  const unknown = /\b(?:UNKNOWN|TBD|UNASSIGNED|NONE|NULL|NA|VACANT|REDACTED|EXEMPT|UNAVAILABLE|NO ADDRESS|UNIT|APT|STE|SUITE)\b|^0+$/i;
  if (!m || !z || !/^[A-Z .'-]+$/.test(city) || !/^[A-Z]{2}$/.test(state) ||
      [m[3],city,m[6]].some(v=>v && unknown.test(v))) throw Error('Missing or ambiguous address');
  const suffix=m[4]==='AV'?'AVE':m[4];
  return {
    country_code:'US',state_code:state,city_name:city,postal_code:z[1],plus_four_postal_code:z[2]||null,
    street_number:m[1],street_pre_directional_text:m[2]||null,street_name:m[3],
    street_suffix_type:suffix[0]+suffix.slice(1).toLowerCase(),street_post_directional_text:m[5]||null,
    unit_identifier:m[6]||null,route_number:null
  };
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const sources = {};
  const link = (type,from,to) => writeRelationship({ type, from, to, name:'relationship_'+from+'_'+to });
  for (const {name,request} of input.captures.captures) {
    if (sources[name]) throw Error('Ambiguous capture');
    sources[name] = request;
    const key = 'source_http_request_'+name;
    await writeJson(key, request);
    if (input.capture_documents?.[name]) await link('source_http_request_has_source_document',key,input.capture_documents[name]);
  }
  async function add(type,data,source='history',key=type) {
    await writeJson(key,data);
    await link(type+'_has_source_http_request',key,'source_http_request_'+source);
    return key;
  }
  if (Object.keys(sources).sort().join() !== 'history,report') throw Error('Missing or unexpected assessor report');
  const endpoint = 'https://maps.indy.gov/AssessorPropertyCards/handler/proxy.ashx';
  const service = 'https://maps.indy.gov/AssessorPropertyCards.Reports.Service/Service.svc/';
  function report(key,kind) {
    const request = sources[key];
    const args = Object.keys(request.multiValueQueryString||{});
    if (request.method !== 'GET' || request.url !== endpoint || args.length !== 1 ||
        args[0] !== service+kind+'/'+local || JSON.stringify(request.multiValueQueryString[args[0]])!=='[""]')
      throw Error('Report request differs from parcel');
    return pages(readCaptureBytes(key));
  }
  const local = Object.keys(sources.history.multiValueQueryString||{})[0]?.split('/').pop();
  if (!/^(?!0000000)\d{7}$/.test(local)) throw Error('Invalid parcel request');
  const history = report('history','TaxHistoryReport').map(page=>page.map(c=>c.value));
  const details = history[0];
  for (const page of history) {
    for (let i=0;i<page.length;i++) {
      if (page[i]!=='Tax Year:') continue;
      const start=page.indexOf('Parcel#:',i+1);
      const width=start-i-1;
      if (width<1 || width>5 || page[start+width+1]!=='Land Assessment:' ||
          page.slice(start+1,start+1+width).some(v=>v!==local)) throw Error('Foreign or incomplete tax history');
    }
  }
  function field(key) {
    const values=history.flat().filter(s=>s.startsWith(key+': '));
    if (values.length!==1) throw Error('Missing or conflicting '+key);
    return clean(values[0].slice(key.length+2));
  }
  const id=field('State Parcel #'), street=field('Property Address'), city=field('City'), zip=field('Zip');
  if (!/^49-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id) || field('Parcel #')!==local ||
      field('State')!=='IN' || !/^4[67]\d{3}(?:-\d{4})?$/.test(zip) || !city ||
      canon(field('Location'))!==canon(street) || field('Tax District')!==id.slice(-3)) throw invalidSourceRecord;
  const site = address(street,city,'IN',zip);
  await add('normalized_address',{...site,county_name:'Marion'});
  const info=history.flat();
  const start=info.findIndex(s=>s.startsWith('Legal Description: '));
  const end=info.findIndex(s=>s.startsWith('Section: '));
  if (start<0 || end<=start || end-start>12) throw Error('Unrecognized legal description');
  const legal=clean(info.slice(start,end).join(' ').slice('Legal Description: '.length));
  const built=Number(field('Year Built'));
  if (!Number.isInteger(built) || built < 1700 || built > Number(field('Year'))) throw invalidSourceRecord;
  const property={parcel_identifier:id,property_type:'Building',property_legal_description_text:legal||null,
    property_structure_built_year:built,build_status:'Improved'};
  if (['510','511'].includes(field('Use Code'))) {
    property.number_of_units=1;
    property.property_usage_type='Residential';
  }

  const card = report('report','PropertyCard');
  const front = card[0];
  const at = (cells,y,left,right,tol=1.3) => cells.filter(c=>Math.abs(c.y-y)<tol && c.x>=left && c.x<right).sort((u,v)=>u.x-v.x).map(c=>c.value).join(' ');
  if (card.some((p,i)=>!p.some(c=>c.value==='Page '+(i+1)+' of '+card.length)))
    throw Error('Incomplete card pages');
  const label = front.find(c=>c.value==='Property Address' && c.x<100);
  if (front.filter(c=>c.value==='Property Address' && c.x<100).length!==1 ||
      at(front,505,70,189)!==field('Tax District') || at(front,578,70,189)!=='Marion, IN' || at(front,515,70,189)!==field('Use Code') ||
      at(front,587,0,110)!==local || at(front,524,70,189)!==id ||
      canon(at(front,label.y-9.8,0,189))!==canon(street) || canon(at(front,label.y-18.8,0,189))!==canon(city+' IN '+zip) ||
      card.slice(1).some(p=>!p.some(c=>c.value===local) ||
        (p.some(c=>c.value==='Property Address') && !p.some(c=>canon(c.value)===canon(street))))) throw invalidSourceRecord;

  const blank = keys => Object.fromEntries(keys.split(' ').map(k=>[k,null]));
  const residential = card.filter(p=>p.some(c=>['Residential','Agriculture'].includes(c.value)) && p.some(c=>c.value==='Dwelling'));
  if (residential.length!==1) throw Error('Expected one assessment card with dwelling');
  const b = residential[0];
  const features = [];
  const groups = {};
  function space(space_type,size_square_feet=null,extra={}) {
    const n = groups[space_type] = (groups[space_type]||0)+1;
    // Layout requires two booleans. Finished space here means habitable
    // living area. Exterior and service spaces do not add living area.
    const is_exterior = /Patio|Deck|Porch|Stoop/.test(space_type);
    const is_finished = /Bedroom|Bathroom|Family Room|Dining Room/.test(space_type);
    features.push({...blank('space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality'),space_type,space_type_index:String(n),size_square_feet,is_exterior,is_finished,...extra});
  }
  // Read actual construction year (not effective age), area and completion.
  // The summary includes unfinished basements, so use Fin.Liv.Area for living space.
  const rows = b.filter(c=>c.x>=360 && c.x<380 && c.y<=251 && /^\d{4}$/.test(c.value)).map(c=>{
    const col = (lo,hi) => at(b,c.y,lo,hi,0.2);
    const size = col(500,540), dims = /^(\d+)x(\d+)$/i.exec(size);
    return {use:col(249,300),year:+c.value,effective:+col(381,405),units:+col(560,576),size:dims ? +dims[1]*+dims[2] : numeric(size),
      material:col(313,343),complete:col(660,686)==='100'};
  });
  const house = rows.find(r=>r.use==='Dwelling');
  if (!house?.year || !house.size || rows.filter(r=>r.use==='Dwelling').length!==1) throw invalidSourceRecord;
  if (property.property_structure_built_year && house.year!==property.property_structure_built_year) throw invalidSourceRecord;
  if (house.effective>=house.year && house.effective<=+field('Year')) property.property_effective_built_year=house.effective;
  if (house.complete) property.build_status = 'Improved';
  const structure = blank('architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators');
  const stories = numeric(at(b,580,91,122,2));
  if (stories>0) structure.number_of_stories = stories;
  if (house.material==='Brick') structure.exterior_wall_material_primary='Brick';
  if (house.material==='Concr' && b.some(c=>c.value==='Blk' && c.x>310 && c.y>241)) structure.exterior_wall_material_primary='Concrete Block';
  const floorRows = b.filter(c=>c.x>=125 && c.x<160 && c.y>450 && c.y<529 && /^(?:\d\.\d{2}|Basement|Attic)$/.test(c.value));
  let living = 0;
  for (const c of floorRows) {
    const size = numeric(at(b,c.y,94,125)), finished = numeric(at(b,c.y,169,210));
    if (!size) continue;
    if (finished > size) throw Error('Invalid finished area');
    const type = c.value==='Basement' || c.value==='Attic' ? c.value : 'Floor';
    space(type,size,finished ? {livable_area_sq_ft:finished,is_finished:finished===size} : {});
    if (finished && type!=='Basement') living+=finished;
    if (finished && c.value==='1.00') structure.finished_base_area=finished;
    if (finished && +c.value>1) structure.finished_upper_story_area=(structure.finished_upper_story_area||0)+finished;
    if (finished && type==='Basement') structure.finished_basement_area=finished;
  }
  const dwelling='layout_'+(features.length+1);
  const conditioned=b.find(c=>c.x>=130 && c.x<160 && c.value.startsWith('Air Conditioning'));
  const air=conditioned && numeric(at(b,conditioned.y,105,130,0.3));
  if (air>house.size) throw Error('Air-conditioned area exceeds dwelling area');
  space('Building',house.size,{built_year:house.year,is_finished:living>0,
    ...(living?{livable_area_sq_ft:living}:{}),...(air>0?{area_under_air_sq_ft:air}:{})});

  for (const row of rows) {
    const type = row.use==='Swimming Pool' ? 'Pool Area' :
      /^T3 /.test(row.use) ? 'Building' : {'Main Garage':'Detached Garage','Utility Shed':'Shed','Patio-Pine-':'Patio','Lean-to':'Building','Garage':'Detached Garage'}[row.use];
    if (type && row.size) {
      if (row.units>100) throw invalidSourceRecord;
      for (let i=0;i<(row.units||1);i++) space(type,row.size,{built_year:row.year,is_exterior:type==='Pool Area' || type==='Patio'});
    }

  }
  for (const c of b.filter(c=>c.x>565 && c.y>390 && /^sf\s*-/.test(c.value))) {
    const row = at(b,c.y,565,785,0.2);
    const m = /(\d+)\s*sf\s*-/.exec(row);
    const type = /^Porch- Open/i.test(row)?'Open Porch':/^Porch- Enclos/i.test(row)?'Enclosed Porch':
      /^Stoop/i.test(row)?'Stoop':/^Patio/i.test(row)?'Patio':/Deck/i.test(row)?'Deck':null;
    if (m && type) space(type,+m[1],{is_exterior:true});
  }
  for (const [label,type] of [['Bedrooms','Bedroom'],['Full Baths','Full Bathroom'],['Half Baths','Half Bathroom / Powder Room'],
      ['Family Room','Family Room'],['Formal Dining Room','Dining Room']]) {
    const c = b.find(item=>item.value===label && item.x<60);
    if (!c) continue;
    const count = +at(b,c.y,65,/Baths/.test(label)?80:104,0.2);
    if (count>0 && count<=50) for (let i=0;i<count;i++) space(type);
  }
  for (const type of ['Attached Garage','Attached Carport']) {
    const cell=b.find(c=>c.x>=130 && c.x<160 && c.value.startsWith(type));
    const area=cell && numeric(at(b,cell.y,101,130,0.3));
    if (area>0) space(type,area,{is_exterior:type==='Attached Carport'});
  }
  const utility = blank('cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues');
  const fixtures = numeric(at(b,34,85,105,2));
  if (fixtures>0) utility.plumbing_fixture_count = fixtures;
  const tick = (page,x,y) => page.checked.some(p=>Math.abs(p.x-x)<2.5 && Math.abs(p.y-y)<3);
  if (tick(b,90,429)) structure.roof_material_type='Shingle';
  if (tick(b,199,549)) structure.foundation_type='Full Basement';
  else if ([558,567,576].some(y=>tick(b,199,y))) structure.foundation_type='Partial Basement';
  else if (tick(b,235,549)) structure.foundation_type='Crawl Space';
  else if (b.some(c=>c.value==='Crawl' && c.x>125 && numeric(at(b,c.y,94,125))>0)) structure.foundation_type='Crawl Space';
  if (tick(b,85,139)) utility.heating_system_type='Central';
  if (tick(b,85,121)) utility.heating_system_type='HeatPump';
  if (tick(b,85,95)) utility.cooling_system_type='CentralAir';
  if (tick(front,54,396)) utility.water_source_type='Public';
  if (tick(front,54,387)) utility.sewer_type='Public';
  const ground = features.find(l=>l.space_type==='Floor');
  if (ground && tick(b,62,322)) {
    ground.flooring_material_type='Carpet';
    if (stories===1) structure.flooring_material_primary='Carpet';
  }
  if (ground && tick(b,62,349)) ground.flooring_material_type='Wood';


  await add('property',property);
  await link('property_has_source_http_request','property','source_http_request_report');
  await link('property_has_address','property','normalized_address');
  const lotNumber = /\bL(?:OT)?\s*(\d+[A-Z]?)$/i.exec(legal) || /\bLOTS\s+([0-9 ,&]+)$/i.exec(legal);
  await add('location',{township:field('Township'),range:field('Range'),section:field('Section'),
    block:null,lot:lotNumber?.[1]||null});
  await link('property_has_location','property','location');

  for (const key of Object.keys(sources).filter(name=>name==='report'||name==='history')) {
    const request = sources[key];
    const original_url = request.url+'?'+Object.keys(request.multiValueQueryString)[0];
    const title = original_url.includes('/PropertyCard/') ? 'Property Record Card' : 'Parcel Detail History';
    const name = await add('file',{name:title+' '+local,file_format:'pdf',original_url},key,'file_'+key);
    await link('property_has_file','property',name);
  }

  // Transfer dates occupy the Date column. The second date printed in the
  // grantor column may be a placeholder. Use the separate deed report to
  // reconcile filing dates and deed types, including older unpriced deeds.
  function date(s) {
    const v = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
    const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(s.slice(0,3))+1;
    const [m,d,y] = v ? v.slice(1) : [month,s.slice(4,6),s.slice(-4)];
    const iso = [y,String(m).padStart(2,'0'),String(d).padStart(2,'0')].join('-');
    if (new Date(iso).toISOString().slice(0,10)!==iso) throw invalidSourceRecord;
    return iso;
  }
  const transfers = [];
  for (const c of front.filter(c=>c.y>475 && c.y<585 && c.x>=396 && c.x<451 && /^[A-Z][a-z]{2} \d{2}, \d{4}$/.test(c.value))) {
    const price = at(front,c.y,677,740);
    const type = at(front,c.y,740,790);
    if (!/^\d[\d,]*\.\d{2}$/.test(price) || !type || c.value==='Jan 01, 1900') throw invalidSourceRecord;
    const data = {ownership_transfer_date:date(c.value)};
    // A zero for an administrative transfer does not document a purchase.
    if (numeric(price)>0) data.purchase_price_amount = numeric(price);
    const stamp = / - ([A-Z][a-z]{2} \d{2}, \d{4})$/.exec(at(front,c.y,451,650,1.5));
    transfers.push({data,execution:stamp && stamp[1]!=='Jan 01, 1900' ? date(stamp[1]) : null,source:'report'});
  }
  if (front.filter(c=>c.y>475 && c.y<585 && c.x>=740 && c.x<790).length!==transfers.length)
    throw invalidSourceRecord;
  const deed = field('Deed Type');
  const filed = field('File Date'), executed = field('Deed Date');
  if (deed && executed && !/^(?:1\/1\/1900|0\/)/.test(executed)) {
    const dt = date(executed);
    const candidates = transfers.filter(t=>t.data.ownership_transfer_date===dt || (filed && t.data.ownership_transfer_date===date(filed)));
    if (!candidates.length) transfers.push({source:'history',data:{ownership_transfer_date:dt},deed});
    else {
      // Require an unambiguous execution date when filings share a day.
      const exact=candidates.filter(t=>t.execution===dt);
      if (exact.length===1) exact[0].deed=deed;
      else if (candidates.length===1 && !candidates[0].execution) candidates[0].deed=deed;
    }
  }
  transfers.sort((u,v)=>v.data.ownership_transfer_date.localeCompare(u.data.ownership_transfer_date)
    || (v.data.purchase_price_amount||0)-(u.data.purchase_price_amount||0));
  if (!transfers.length) throw invalidSourceRecord;
  const deed_type = {'WARRANTY DEED':'Warranty Deed','QUIT CLAIM':'Quitclaim Deed',
    'SPECIAL WARRANTY DEED':'Special Warranty Deed',"GUARDIAN'S DEED":"Guardian's Deed",
    "SHERIFF'S DEED":"Sheriff's Deed","TRUSTEE'S DEED":"Trustee's Deed"}[deed];
  if (deed_type) {
    await add('deed',{deed_type},'history');
    await link('deed_has_file','deed','file_history');
  }
  for (const [index,t] of transfers.entries()) {
    const sale = await add('sales_history',t.data,t.source,'sales_history_'+(index+1));
    await link('property_has_sales_history','property',sale);
    if (deed_type && t.deed) await link('sales_history_has_deed',sale,'deed');
  }

  const years = [];
  function tax(year,row) {
    const value = label => {
      if (!/^-?\$?[\d,]+(?:\.\d{2})?$/.test(row[label])) throw invalidSourceRecord;
      const v = numeric(row[label]);
      if (!Number.isFinite(v)) throw Error('Invalid '+label+' for '+year);
      return v;
    };
    if (!/^\d{4}$/.test(year)) throw invalidSourceRecord;
    const data = {
      tax_year:+year,property_land_amount:value('Land Assessment'),property_building_amount:value('Improvements'),
      property_assessed_value_amount:value('Gross Assessment'),property_exemption_amount:value('Deductions/Exemptions'),
      property_taxable_value_amount:value('Net Assessment'),yearly_tax_amount:value('Net Annual Tax'),
      monthly_tax_amount:null,period_start_date:null,period_end_date:null
    };
    // Only the current assessment labels the rate as a percentage. Prior
    // columns show dollar-formatted rates and identical "Gross Tax" cells.
    if (/^[\d.]+%$/.test(row['Tax Rate'])) data.millage_rate = Number(row['Tax Rate'].slice(0,-1))*10;
    years.push(data);
  }
  const now = Object.fromEntries(details.map(s=>s.split(': ')));
  tax(now.Year,now);
  for (const page of history.slice(1)) {
    for (let i=0;i<page.length;i++) {
      if (page[i] !== 'Tax Year:') continue;
      const start = i+1, end = page.indexOf('Parcel#:',start);
      if (end <= start || end-start>5) throw Error('Tax table width');
      const dates = page.slice(start,end);
      let pos = end;
      const rows = dates.map(()=>({}));
      while (pos<page.length && page[pos]!=='Tax Year:') {
        const label = page[pos++].replace(/:$/,'');
        for (const row of rows) row[label]=page[pos++];
        if (label==='Half Year Tax') break;
      }
      rows.forEach((row,j)=>{
        if (row['Parcel#']!==local) throw invalidSourceRecord;
        tax(dates[j],row);
      });
    }
  }
  if (years.length<2) throw invalidSourceRecord;
  for (const [i,data] of years.entries()) {
    // Only the dwelling row, before neighborhood and trending factors.
    // Other buildings have their own separate costs on the same card.
    if (data.tax_year === +at(front,596,620,652)) {
      const y = b.find(c=>c.value==='Dwelling' && c.x>=249 && c.x<300)?.y;
      const replacement = numeric(at(b,y,576,615,0.2));
      const depreciated = numeric(at(b,y,636,661,0.2));
      if (replacement>0) data.building_replacement_cost_amount=replacement;
      if (depreciated>0) data.building_depreciated_value_amount=depreciated;
    }
    // Preserve repeated years as separate columns. A zero assessment
    // alongside a nonzero annual tax can be a separate billing period.
    if (i<3 && +at(front,460,605+i*66,668+i*66)===data.tax_year) {
      for (const [y,key] of [[416,'property_land_amount'],[379,'property_building_amount'],[362,'property_assessed_value_amount']]) {
        if (numeric(at(front,y,605+i*66,668+i*66))!==data[key]) throw Error('Inconsistent assessment for '+data.tax_year);
      }
    }
    const key = await add('tax',data,'history','tax_'+(i+1));
    await link('property_has_tax','property',key);
    if (data.building_replacement_cost_amount || (i<3 && +at(front,460,605+i*66,668+i*66)===data.tax_year)) await link('tax_has_source_http_request',key,'source_http_request_report');

  }

  await add('parcel',{parcel_identifier:id});
  await link('property_has_parcel','property','parcel');
  const lot = blank('lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues');
  const acreageCell=front.find(c=>c.value==='Total Acreage' || c.value==='Parcel Acreage');
  if (!acreageCell) throw Error('No acreage label');
  const acreage=numeric(acreageCell.value==='Total Acreage' ? at(front,acreageCell.y,390,455) : at(front,acreageCell.y,670,710));
  if (!(acreage>0)) throw Error('No positive acreage');
  // Only actual street frontage is measured. Effective depth is a valuation input.
  const fronts=front.filter(c=>c.x>270 && c.x<310 && /^F-/.test(c.value));
  if (fronts.length===1) {
    const feet=numeric(at(front,fronts[0].y,310,350,2));
    if (Number.isInteger(feet) && feet>0) lot.lot_length_feet=feet;
  }
  lot.lot_size_acre=acreage;
  lot.lot_type=acreage>0.25?'GreaterThanOneQuarterAcre':'LessThanOrEqualToOneQuarterAcre';
  await add('lot',lot,'report');
  await link('property_has_lot','property','lot');
  for (const [index,data] of features.entries()) {
    const layout = await add('layout',data,'report','layout_'+(index+1));
    await link('property_has_layout','property',layout);
  }
  for (const [index,data] of features.entries()) {
    if (['Floor','Basement','Attic','Bedroom','Full Bathroom','Half Bathroom / Powder Room','Family Room',
        'Dining Room','Attached Garage','Attached Carport'].includes(data.space_type))
      await link('layout_has_layout',dwelling,'layout_'+(index+1));
  }
  for (const [type,data] of [['structure',structure],['utility',utility]]) {
    if (!Object.values(data).some(v=>v!==null)) continue;
    await add(type,data,'report');
    await link('property_has_'+type,'property',type);
    await link('layout_has_'+type,dwelling,type);
  }
  // Mailing information belongs to owners, not to the collateral address.
  const line=at(front,524,190,395).replace(/(\d) (TH|ND|RD|ST)\b/g,'$1$2');
  const region=/^([A-Z .'-]+), ([A-Z]{2}) (\d{5})(?:-(\d{4})|--\d+)?$/.exec(at(front,515,190,395));
  let mailing;
  async function ownerLink(type,key) {
    await link(type+'_has_property',key,'property');
    if (!line || !region) return;
    if (!mailing) {
      let data;
      try { data=address(line,region[1],region[2],region[3]+(region[4]?'-'+region[4]:'')); }
      catch { return; } // A non-street mailing address cannot be normalized.
      mailing=await add('normalized_address',data,'report','normalized_address_mailing');
    }
    await link(type+'_has_mailing_address',key,mailing);
  }
  const cardOwner=front.filter(c=>c.x>=190 && c.x<396 && c.y>538 && c.y<585)
    .sort((a,b)=>b.y-a.y || a.x-b.x).map(c=>c.value).join(' ');
  if (canon(cardOwner)!==canon(field('Owner Name'))) throw Error('Conflicting ownership records');
  const owner=field('Owner Name').replace(/[, ]+$/,'');
  const title = s => s.toLowerCase().replace(/\b[a-z]/g,c=>c.toUpperCase());
  if (/\b(LLC|INC|CORPORATION|LTD|DEPARTMENT)\b|^SECRETARY OF /i.test(owner)) {
    await add('company',{name:owner,sunbiz_document_number:null});
    await ownerLink('company','company');
  } else {
    const parts = owner.split(/\s*&\s*,?\s*/);
    const last = parts[0].split(',')[0];
    for (const [index,s] of parts.entries()) {
      const name = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z]+))?$/.exec(s) ||
        (index && /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z]))?$/.exec(last+', '+s));
      const separate = index && /^([A-Z'-]+) ([A-Z]+) ([A-Z'-]+)$/.exec(s);
      if (!name && !separate) continue;
      const [,surname,first,middle] = name || ['',separate[3],separate[1],separate[2]];
      const person = await add('person',{...blank('birth_date first_name last_name middle_name prefix_name suffix_name us_citizenship_status veteran_status'),first_name:title(first),last_name:title(surname),
        middle_name:middle?title(middle):null},'history','person_'+(index+1));
      await ownerLink('person',person);
    }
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
