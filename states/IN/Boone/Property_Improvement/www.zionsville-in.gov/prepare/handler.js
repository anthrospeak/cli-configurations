// The publisher emits text PDFs with direct-length zlib page streams. Decode
// those streams only, skipping JPEGs, drawing images and embedded fonts.
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31) throw Error('Bad zlib header');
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
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized publisher page');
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

// Planning Monthly Reports published at /Archive.aspx?AMID=43.
// Each number locates a complete monthly publication, never a permit or a parcel.
const reports = {
  '2025-01':2132,'2025-02':2146,'2025-03':2154,'2025-04':2161,'2025-05':2168,'2025-06':2173,
  '2025-07':2180,'2025-08':2186,'2025-09':2193,'2025-10':2203,'2025-11':2209,'2025-12':2217,
  '2026-01':2236,'2026-02':2250,'2026-03':2257,'2026-04':2269,'2026-05':2279,'2026-06':2286,
  '2026-07':2291,'2026-08':2301,'2026-09':2308,'2026-10':2318,'2026-11':2328
}
function url(month) {
  if (!Object.hasOwn(reports,month)) throw Error('No indexed planning publication for '+month)
  return 'https://www.zionsville-in.gov/ArchiveCenter/ViewFile/Item/'+reports[month]
}
function date(value) {
  if (typeof value!=='string' || !/^20\d\d-\d\d-\d\d$/.test(value) || new Date(value).toISOString().slice(0,10)!==value)
    throw Error('Invalid permit date')
  return value
}
// Two versions of the rotated report use WinAnsi text and embedded Arial glyphs.
// Reassemble split content streams before decoding any strings.
function detailPages(bytes) {
  const pdf=binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete permit PDF')
  let content=''
  for (const m of pdf.matchAll(/<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/g)) {
    const offset=m.index+m[0].length
    content+=inflate(bytes.slice(offset,offset+Number(m[1])))
    if (content.length>12000000) throw Error('Unexpected monthly report size')
  }
  const decoded=content.replace(/<([0-9a-fA-F\s]+)>/g,(_,hex)=>{
    hex=hex.replace(/\s/g,'')
    if (hex.length%4) return _
    return '('+hex.replace(/.{4}/g,h=>{
      const code=parseInt(h,16)+29
      return code<32 || code>126 ? '\uFFFD' : String.fromCharCode(code).replace(/[()\\]/g,'\\$&')
    })+')'
  })
  return decoded.split('(Town Of Zionsville)Tj').slice(1).filter(s=>s.includes('(Planning and Building Permit Detail)Tj'))
}
function textCell(block,join) {
  const parts=[]
  for (const line of block.split(/\r?\n/)) {
    if (!/T[jJ]\s*$/.test(line)) continue
    if (line.includes('<')) throw Error('Unsupported permit font')
    let word=''
    for (const m of line.matchAll(/\(((?:\\.|[^\\()])*)\)|(-?[\d.]+)/g)) {
      if (m[1]!==undefined) word+=m[1].replace(/\\([()\\])/g,'$1')
      else if (+m[2]<-160) word+=' '
    }
    parts.push(word)
  }
  return parts.join(join).trim().replace(/\s+/g,' ')
}
function permits(bytes,month) {
  const year=month.slice(0,4), name='January February March April May June July August September October November December'.split(' ')[Number(month.slice(5))-1]
  const rows=[],seen=new Set()
  let total
  for (const [index,page] of detailPages(bytes).entries()) {
    const header=page.slice(0,3000)
    const match=/\(Total Combined permits issued for the month of ([A-Za-z]+): (\d+)\)Tj/.exec(header)
    if (!match || match[1]!==name || !header.includes('('+name+' '+year+')Tj') ||
        !header.includes('(Page: '+(index+1)+')Tj') || !header.includes('(Permit #)Tj') ||
        !header.includes('(ILP Cost)Tj') || !header.includes('(Address)Tj') || !header.includes('(Zip Code)Tj') ||
        (total!==undefined && total!==Number(match[2]))) throw Error('Wrong month or permit detail layout')
    total=Number(match[2])
    const table=new Map()
    for (const m of page.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      const pos=/0 8 -8 -?0 ([.\d]+) ([.\d]+) Tm/.exec(m[1])
      if (!pos || +pos[1]<130) continue
      const row=Math.floor((+pos[1]-130)/25)
      const col=[55,95,135,195,245,295,345,395,455,515,575,635,675,725].filter(x=>+pos[2]>=x).length
      if (!table.has(row)) table.set(row,[])
      const cells=table.get(row)
      if (cells[col]!==undefined) throw Error('Conflicting permit cells')
      cells[col]=textCell(m[1],col?' ':'')
    }
    for (const cells of table.values()) {
      const [permit,mon,day]=cells
      if (!/^\d*[UR]20\d{2}-\d+$/.test(permit) || !permit.includes(year+'-') || seen.has(permit) ||
          mon!==name || !/^\d{1,2}$/.test(day)) throw Error('Missing or ambiguous issued permit')
      seen.add(permit)
      rows.push({permit,issued:date(month+'-'+day.padStart(2,'0')),cells})
    }
  }
  if (!total || total!==rows.length) throw Error('Incomplete permit register')
  return rows
}
async function monthReport(tools, month) {
  const res = await tools.http.get(url(month))
  if (res.status !== 200 || res.type !== 'application/pdf' || res.url !== url(month))
    throw Error('Zionsville report unavailable: ' + res.status)
  return { res, rows: permits(res.body, month) }
}
export async function list({ from, to, tools, params, ...other }) {
  if (Object.keys(params || {}).length || Object.keys(other).length || date(from) > date(to))
    throw Error('Expected only issue dates')
  const output = []
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); ) {
    const { rows } = await monthReport(tools, m)
    for (const r of rows) {
      if (r.issued >= from && r.issued <= to)
        output.push({ request_identifier: r.permit, issued: r.issued })
    }
    const d = new Date(m + '-01')
    d.setUTCMonth(d.getUTCMonth() + 1)
    m = d.toISOString().slice(0, 7)
  }
  return output
}
export async function fetch({ input, tools, params }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !== 'issued,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^\d*[UR]20\d{2}-\d+$/.test(input.request_identifier)
  )
    throw Error('Expected an unchanged issue list row')
  const { res, rows } = await monthReport(tools, date(input.issued).slice(0, 7))
  if (
    rows.filter((r) => r.permit === input.request_identifier && r.issued === input.issued)
      .length !== 1
  )
    throw Error('No matching issued permit')
  await tools.capture.save('report', res)
}
