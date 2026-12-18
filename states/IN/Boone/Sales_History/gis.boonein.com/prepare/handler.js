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

const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IN (4[67]\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || /\b(?:UNKNOWN|TBD|UNASSIGNED|NONE|NULL)\b/.test(place[1]) || typeof unit !== 'string' || !line)
    throw Error('Missing Boone property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw Error('Invalid unit')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO ADDRESS|NOT ASSIGNED|REDACTED|COMMON PROPERTY)\b/.test(name)
  )
    throw Error('Ambiguous or placeholder situs')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Boone',
    country_code: 'US',
    route_number: null,
  }
}
const endpoint = 'https://gis.boonein.com/gisprc.prtfr'
const pinPattern = /^(?!000-)\d{3}-\d{5}-\d{2}$/
const at = (page,y,left,right,tol=1.4) => page.filter(c=>Math.abs(c.y-y)<tol && c.x>=left && c.x<right)
  .sort((u,v)=>u.x-v.x).map(c=>c.value).join(' ').replace(/\s+/g,' ').trim()
const lines = (p,left,right,bottom,top) => p.filter(c=>c.x>=left && c.x<right && c.y>=bottom && c.y<top)
  .sort((a,b)=>Math.abs(a.y-b.y)<1 ? a.x-b.x : b.y-a.y).map(c=>c.value).join(' ').replace(/\s+/g,' ').trim()

function readCard(bytes,pin) {
  const card = pages(bytes)
  const [front,b] = card
  if (card.length!==2 || card.some((p,i)=>!p.some(c=>c.value==='Page '+(i+1)+' of 2') ||
      !p.some(c=>c.value==='INDIANA PROPERTY RECORD CARD') ||
      p.filter(c=>pinPattern.test(c.value) && c.value!==pin).length ||
      !p.some(c=>c.value==='Card 1')) ||
      at(front,587,0,189)!==pin || at(b,578,311,414)!==pin ||
      at(front,578,70,189)!=='BOONE, IN' || at(front,596,620,652)!=='2026' ||
      at(front,477,0,189)!=='Property Address' || at(front,524,0,70)!=='Alt Parcel' ||
      front.filter(c=>c.value==='Property Address').length!==1)
    throw Error('Incorrect or incomplete Boone property record card')
  const id=at(front,524,70,189)
  if (!/^06-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id)) throw Error('Missing Boone state PIN')
  // Only read the left Property Address block. The center column belongs to the owner.
  const street=at(front,467,0,189), second=at(front,458,0,189), third=at(front,449,0,189)
  if (third && !/^(?:UNIT |APT |STE |SUITE |# ?)\w[\w-]*$/.test(second) ||
      lines(front,0,189,412,447) || lines(front,0,189,412,474)!==[street,second,third].filter(Boolean).join(' '))
    throw Error('Ambiguous property address lines')
  const site=address(street,third?second:'',(third||second).replace(', IN ',' IN '))
  const code=at(front,515,70,189), subclass=at(front,346,190,450)
  const kind={'500':'LandParcel','510':'SingleFamily','550':'Condominium'}[code]
  if (!kind || !subclass.endsWith('-'+code) || (code==='550' && !site.unit_identifier))
    throw Error('Unsupported use or unidentified unit')
  const legal=lines(front,190,396,361,436)
  const dwelling=b.filter(c=>c.value==='Dwelling' && c.x>=249 && c.x<300)
  if (dwelling.length!==(code==='500'?0:1)) throw Error('Unexpected dwelling count')
  return {id,site,front,b,kind,legal,y:dwelling[0]?.y}
}
function numeric(text) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) throw Error('Expected a numeric cell, got '+text)
  return Number(text.replace(/,/g,''))
}
function transfers(front) {
  const rows=front.filter(c=>c.x>=396 && c.x<451 && c.y>475 && c.y<585)
  if (at(front,596,396,590)!=='Transfer of Ownership' || at(front,587,396,451)!=='Date' ||
      front.filter(c=>c.x>=740 && c.x<790 && c.y>475 && c.y<585).length!==rows.length)
    throw Error('Incomplete transfer table')
  const flagged=front.some(c=>/\b(?:multi[- ]?(?:parcel|lot)|multiple parcels?|parcels|combined sale|package sale|sold with|bulk sale|lots|bundle|assemblage)\b/i.test(c.value) && !(c.x<189 && c.y>480))
  return rows.map(c=>{
    const match=/^([A-Z][a-z]{2}) (\d{2}), (\d{4})$/.exec(c.value)
    if (!match) throw Error('Unrecognized ownership date')
    const month='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(match[1])+1
    const date=match[3]+'-'+String(month).padStart(2,'0')+'-'+match[2]
    if (!month || date<'1800-01-01' || date>'2026-12-31' || ['1899-12-30','1900-01-01'].includes(date) ||
        new Date(date).toISOString().slice(0,10)!==date) throw Error('Invalid transfer date')
    const price=at(front,c.y,677,740), type=at(front,c.y,740,790)
    if (!/^\d[\d,]*\.\d\d$/.test(price) || !type || !/^[YN]$/.test(at(front,c.y,650,677)))
      throw Error('Malformed transfer')
    const sale={ownership_transfer_date:date}
    // Preserve non-qualified transfers. Split and combined consideration is unallocated.
    if (!flagged && type==='Straight' && numeric(price)>0) sale.purchase_price_amount=numeric(price)
    const grantor=at(front,c.y,451,650,2).replace(/ - [A-Z][a-z]{2} \d{2}, \d{4}$/,'')
    return {sale,grantor}
  })
}
export async function fetch({input,params,tools}) {
  if (!input || Object.keys(input).join()!=='parcel_id' || Object.keys(params || {}).length ||
      typeof input.parcel_id!=='string' || !pinPattern.test(input.parcel_id))
    throw Error('Expected only a Boone local parcel_id in 000-00000-00 format')
  const pin=input.parcel_id
  const reply=await tools.http.request({url:endpoint,method:'GET',multiValueQueryString:{year:['2026'],parcel:[pin]}})
  if (reply.status!==200 || reply.type!=='application/pdf') throw Error('Missing property card PDF')
  const card=readCard(reply.body,pin)
  if (!transfers(card.front).length) throw Error('No ownership transfers')
  await tools.capture.save('card',reply)
}
