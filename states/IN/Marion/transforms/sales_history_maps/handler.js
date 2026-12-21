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

  await add('property',property);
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
    transfers.push({data,source:'report'});
  }
  if (front.filter(c=>c.y>475 && c.y<585 && c.x>=740 && c.x<790).length!==transfers.length)
    throw invalidSourceRecord;
  const deed = field('Deed Type');
  const filed = field('File Date'), executed = field('Deed Date');
  if (deed && executed && !/^(?:1\/1\/1900|0\/)/.test(executed)) {
    const dt = date(executed);
    const candidates = transfers.filter(t=>t.data.ownership_transfer_date===dt || (filed && t.data.ownership_transfer_date===date(filed)));
    if (!candidates.length) transfers.push({source:'history',data:{ownership_transfer_date:dt}});
  }
  transfers.sort((u,v)=>v.data.ownership_transfer_date.localeCompare(u.data.ownership_transfer_date)
    || (v.data.purchase_price_amount||0)-(u.data.purchase_price_amount||0));
  if (!transfers.length) throw noPublishedTransfer;
  for (const [index,t] of transfers.entries()) {
    const sale = await add('sales_history',t.data,t.source,'sales_history_'+(index+1));

    // Sales History has one direct edge. All older transfers carry provenance.
    if (!index) {
      await link('property_has_sales_history','property',sale);
      await link('sales_history_has_file',sale,'file_'+t.source);
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
