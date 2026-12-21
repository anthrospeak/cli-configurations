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
  if (Object.keys(sources).sort().join() !== 'history') throw Error('Missing or unexpected assessor report');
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
    // Preserve repeated years as separate columns. A zero assessment
    // alongside a nonzero annual tax can be a separate billing period.
    const key = await add('tax',data,'history','tax_'+(i+1));
    await link('property_has_tax','property',key);
    await link('tax_has_file',key,'file_history');
  }
  const homestead = history.flat().find(s=>/Standard Deduction.*Homestead Amount:/i.test(s));
  if (homestead) {
    const amount = numeric(homestead.split('Amount: ')[1]);
    if (amount>0) {
      await add('tax_exemption',{exemption_type:'Homestead',exemption_value:amount,tax_year:years[0].tax_year},'history');
      await link('tax_has_exemptions','tax_1','tax_exemption');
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["report"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
