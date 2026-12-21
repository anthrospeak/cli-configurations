// Bounded DEFLATE decoder for the PDF page streams in the standalone CLI runtime.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32) throw Error('Unexpected PDF compression');
  let cursor = 2,
    bits = 0,
    count = 0;
  const output = new Uint8Array(512 * 1024);
  let length = 0;
  function read(width) {
    while (count < width) {
      if (cursor >= bytes.length) throw Error('Short PDF stream');
      bits |= bytes[cursor++] << count;
      count += 8;
    }
    const value = bits & ((1 << width) - 1);
    bits >>>= width;
    count -= width;
    return value;
  }
  // Canonical Huffman codes, in DEFLATE transmission order.
  function decoder(widths) {
    const max = Math.max(...widths);
    const table = new Uint32Array(1 << max);
    let code = 0;
    for (let n = 1; n <= max; n++) {
      code <<= 1;
      for (let symbol = 0; symbol < widths.length; symbol++) {
        if (widths[symbol] !== n) continue;
        let reversed = 0;
        for (let i = 0; i < n; i++) reversed = (reversed << 1) | ((code >> i) & 1);
        for (let i = reversed; i < table.length; i += 1 << n) table[i] = (symbol << 5) | n;
        code++;
      }
    }
    return () => {
      while (count < max) {
        if (cursor >= bytes.length) throw Error('Truncated code');
        bits |= bytes[cursor++] << count;
        count += 8;
      }
      const entry = table[bits & (table.length - 1)];
      if (!entry) throw Error('Bad Huffman code');
      bits >>>= entry & 31;
      count -= entry & 31;
      return entry >>> 5;
    };
  }
  let final;
  do {
    final = read(1);
    const kind = read(2);
    if (kind === 0) {
      read(count % 8);
      const size = read(16);
      if ((size ^ read(16)) !== 65535 || length + size > output.length)
        throw Error('Bad stored block');
      for (let i = 0; i < size; i++) output[length++] = read(8);
      continue;
    }
    let literal, distance;
    if (kind === 1) {
      literal = decoder(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      );
      distance = decoder(Array(32).fill(5));
    } else if (kind === 2) {
      const nl = read(5) + 257,
        nd = read(5) + 1,
        nc = read(4) + 4;
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const widths = Array(19).fill(0);
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3);
      const next = decoder(widths),
        lengths = [];
      while (lengths.length < nl + nd) {
        const symbol = next();
        if (symbol < 16) lengths.push(symbol);
        else {
          const n = symbol === 16 ? 3 + read(2) : symbol === 17 ? 3 + read(3) : 11 + read(7);
          for (let i = 0; i < n; i++) lengths.push(symbol === 16 ? lengths.at(-1) : 0);
        }
      }
      literal = decoder(lengths.slice(0, nl));
      distance = decoder(lengths.slice(nl));
    } else throw Error('Bad block type');
    while (true) {
      const key = literal();
      if (key === 256) break;
      if (length >= output.length) throw Error('PDF stream too large');
      if (key < 256) {
        output[length++] = key;
        continue;
      }
      const l = key - 257;
      const shift = (l >> 2) - 1;
      const size = l < 8 ? l + 3 : l === 28 ? 258 : 3 + ((4 + (l & 3)) << shift) + read(shift);
      const d = distance();
      const extra = (d >> 1) - 1;
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + read(extra);
      if (back > length || length + size > output.length || d >= 30 || l > 28)
        throw Error('Invalid PDF back-reference');
      for (let j = 0; j < size; j++) {
        output[length] = output[length - back];
        length++;
      }
    }
  } while (!final);
  return output.subarray(0, length);
}

function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}

function iso(raw) {
  const m = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(raw)
  const day = m && [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  if (!validDate(day)) throw Error('Invalid permit date')
  return day
}

const origin = 'https://weatherfordtx.gov'
const archive = origin + '/1441/Monthly-Construction-Permit-Reports'
const numberPattern = /^[A-Z]{2,6}-\d\d-\d{4}$/
function reportURL(html, month) {
  const [year, m] = month.split('-')
  const name = 'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' ')[Number(m)-1]
  const slug = [Number(m),name,year].join('-')
  const links = [...html.matchAll(/<a\b[^>]* href="(\/DocumentCenter\/View\/\d+\/([\w-]+))"[^>]*>([^<]+)<\/a>/gi)]
    .filter(x => x[2].toUpperCase() === slug && x[3].trim().toUpperCase() === slug.replaceAll('-', ' '))
  if (links.length !== 1 || /sessionid=|access_token|<input[^>]*(?:token|password|csrf)/i.test(html))
    throw Error('Missing, restricted or ambiguous monthly report')
  return origin + links[0][1]
}

// The city posts a tagged, linearized PDF with an issue-month chart followed
// by a table. Use the page tree, embedded Unicode maps and actual cell positions.
function table(bytes, month) {
  function latin(data) {
    let text = ''
    for (let i = 0; i < data.length; i += 4096) text += String.fromCharCode(...data.subarray(i, i + 4096))
    return text
  }
  if (bytes.length > 4000000) throw Error('Report too large')
  const pdf = latin(bytes)
  if (!pdf.startsWith('%PDF-1.4') || !pdf.trimEnd().endsWith('%%EOF') || pdf.includes('/Encrypt') ||
      Number(/\/Linearized 1\/L (\d+)/.exec(pdf)?.[1]) !== bytes.length) throw Error('Incomplete or unsupported PDF')
  const objects = new Map()
  for (const m of pdf.matchAll(/\r(\d+) 0 obj\r(.*?)\rendobj/gs)) {
    if (objects.has(m[1])) throw Error('Duplicate PDF object')
    objects.set(m[1], m[2])
  }
  function stream(id) {
    const obj = objects.get(id)
    const info = /^<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r\n/.exec(obj)
    if (!info || obj.slice(info[0].length + Number(info[1])) !== '\r\nendstream') throw Error('Bad stream')
    const start = info[0].length
    const compressed = Uint8Array.from(obj.slice(start, start + Number(info[1])), c => c.charCodeAt(0))
    const out = inflate(compressed)
    let a = 1, b = 0
    for (const x of out) { a = (a+x)%65521; b = (a+b)%65521 }
    if (compressed.slice(-4).reduce((n,x) => n*256+x,0) !== b*65536+a) throw Error('Corrupt PDF data')
    return latin(out)
  }
  const fonts = new Map()
  function font(id) {
    if (fonts.has(id)) return fonts.get(id)
    const map = stream(/\/ToUnicode (\d+) 0 R/.exec(objects.get(id))?.[1])
    const width = /begincodespacerange\s*<(0+)>/.exec(map)?.[1].length
    if (![2,4].includes(width)) throw Error('Unsupported font')
    const chars = new Map()
    for (const m of map.matchAll(/^<([A-F0-9]+)> <([A-F0-9]+)>(?: <([A-F0-9]+)>)?$/gm)) {
      if (m[1].length !== width || !m[3] && m[1] === '0'.repeat(width)) continue
      const lo = parseInt(m[1],16), hi = m[3] ? parseInt(m[2],16) : lo
      const start = parseInt(m[3] || m[2],16)
      if (hi-lo > 512) throw Error('Unexpected glyph range')
      for (let n=lo;n<=hi;n++) chars.set(n,String.fromCharCode(start+n-lo))
    }
    const decode = hex => {
      let value = ''
      for (let i=0;i<hex.length;i+=width) {
        const ch = chars.get(parseInt(hex.slice(i,i+width),16))
        if (!ch || i+width>hex.length) throw Error('Unmapped character')
        value += ch
      }
      return value
    }
    fonts.set(id, decode)
    return decode
  }
  const trees = [...objects.values()].filter(o => o.includes('/Type/Pages>>'))
  const references = s => [...s.matchAll(/(\d+) 0 R/g)].map(m => m[1])
  const pages = references(/\/Kids\[(.*?)\]/.exec(trees[0])?.[1] || '')
  if (trees.length !== 1 || pages.length < 2 || pages.length > 60 ||
      pages.length !== Number(/\/Count (\d+)/.exec(trees[0])?.[1])) throw Error('Invalid report pages')
  const cells = [], heads = new Map()
  let title
  for (const [i, page] of pages.entries()) {
    const obj = objects.get(page)
    const contents = references(/\/Contents\s*(\[[^\]]+\]|\d+ 0 R)/.exec(obj)?.[1] || '')
    if (!contents.length) throw Error('Missing report page')
    // Only the first stream of the chart page contains the title.
    for (const ref of i ? contents : contents.slice(0,1)) {
      const raw = stream(ref)
      for (const m of raw.matchAll(/BT\n\/(F\d+) (\d+) Tf\n1 0 0 -1 ([\d.]+) ([\d.]+) Tm\n(.*?)ET\n/gs)) {
        if (m[2] !== (i ? '14' : '20')) continue
        const id = new RegExp('/'+m[1]+' (\\d+) 0 R').exec(obj)?.[1]
        const decode = font(id)
        const x = Math.round(Number(m[3])), y = Number(m[4])
        const v = [...m[5].matchAll(/<([0-9A-F]+)> Tj/g)].map(t => decode(t[1])).join('').trim()
        if (!v || /\bTJ\b/.test(m[5])) throw Error('Unsupported text block')
        if (!i) {
          if (title) throw Error('Conflicting report title')
          title = v
        } else if (i===1 && !cells.length && (v === 'Permit #' || heads.size && !numberPattern.test(v))) {
          if (heads.has(x)) throw Error('Duplicate column')
          heads.set(x,v)
        } else cells.push({ x,y,v })
      }
    }
  }
  const range = /^PERMITS ISSUED BY TYPE \(([\d/]+) 12:00:01 AM TO ([\d/]+) 11:59:59 PM\)$/.exec(title)
  const end = new Date(month+'-01')
  end.setUTCMonth(end.getUTCMonth()+1,0)
  if (!range || iso(range[1]) !== month+'-01' || iso(range[2]) !== end.toISOString().slice(0,10) ||
      [...heads.values()].join('|') !== 'Permit #|Type|Case Sub Types|Case Number Detail|Case Name|Application Date|Issue Date|Status|Expiration Date|Main Address|Fee Total|Parcel')
    throw invalidSourceRecord;
  return cells.map(c => ({ ...c, column: heads.get(c.x) }))
}

function parse(bytes, month) {
  const cells = table(bytes, month)
  const records = new Map()
  let row
  for (const {column,y,v} of cells) {
    if (column === 'Permit #') {
      if (!numberPattern.test(v) || records.has(v) || row && y <= row.y) throw invalidSourceRecord;
      row = { number:v, y, fields:{} }
      records.set(v,row)
    }
    if (!row || !column || y < row.y) throw invalidSourceRecord;
    const multiple = ['Type','Case Name','Main Address','Case Sub Types','Case Number Detail'].includes(column)
    if (!multiple && (y !== row.y || row.fields[column])) throw invalidSourceRecord;
    row.fields[column] = [row.fields[column],v].filter(Boolean).join(' ')
  }
  if (!records.size) throw Error('No permit rows')
  for (const r of records.values()) {
    r.issued = iso(r.fields['Issue Date'])
    if (!r.issued.startsWith(month+'-')) throw Error('Issue month mismatch')
  }
  return records
}

const categories = {
  'Fire Alarm or Access Control': ['FAL','FireProtectionSystem'],
  'Electrical': ['ELE','Electrical'], 'Plumbing': ['PLM','Plumbing'],
  'Irrigation System': ['IRR','LandscapeIrrigation'], 'Fence': ['FNC','Fencing'],
  'Roof Repair or Replace': ['RFF','Roofing'], 'Mechanical': ['MEC','MechanicalHVAC'],
  'Siding Windows and Door Replacement': ['SWD','ExteriorOpeningsAndFinishes','Replacement'],
  'Demolition': ['DEMO','Demolition','Remove'], 'Sign': ['SGN','GeneralBuilding'],
  'Residential Addition': ['RADD','BuildingAddition','Addition'],
  'On-Site Sewage Facility': ['OSSF','Plumbing'], 'Foundation Repair': ['FRP','GeneralBuilding','Repair'],
  'Commercial Accessory Building': ['CACC','CommercialConstruction'],
  'Residential Accessory Building': ['RAS','ResidentialConstruction'],
  'Underground Fire Line': ['UFL','FireProtectionSystem'],
  'Commercial Remodel': ['CREM','CommercialConstruction','Alteration'],
  'Single Family Dwelling': ['RSFD','ResidentialConstruction'],
  'Retaining Wall': ['RWL','GeneralBuilding'], 'Commercial Building': ['COM','CommercialConstruction'],
  'Residential Remodel': ['RREM','ResidentialConstruction','Alteration']
}
function selected(records,id,date) {
  const r = records.get(id)
  if (!r || r.issued !== date) throw invalidSourceRecord;
  const f = r.fields
  const kind = /^(.+) Permit(?: Application)?$/.exec(f.Type)?.[1]
  const category = categories[kind]
  if ((category?.[0] === 'FAL' && !/fire alarm/i.test(f['Case Name'])) || !Object.hasOwn(categories,kind) || category[0] !== id.split('-')[0]) throw invalidSourceRecord;
  const applied = iso(f['Application Date'])
  const fee = f['Fee Total']
  if (applied > date || !['Issued','Finaled'].includes(f.Status) ||
      !/^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(fee) || !/^R(?!0{9})\d{9}$/.test(f.Parcel))
    throw invalidSourceRecord;
  const line = (f['Main Address']||'').toUpperCase().replace(/\s+/g,' ')
  const interstate = /^([1-9]\d{0,5}) ([EW]) (INTERSTATE (\d+)(?: [NS] SERVICE)?)( RD)?, (WEATHERFORD), TX (7608[5-8])$/.exec(line)
  const match = interstate ? [line,interstate[1],interstate[2],interstate[3],interstate[5]?.trim(),null,interstate[6],interstate[7]] : /^([1-9]\d{0,5}[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+?) (ST|RD|LN|DR|AVE|CIR|CT|CV|PKWY|WAY|BLVD|TRL|HWY|PL|LOOP)(?: (?:# ?|APT |STE |SUITE |UNIT )([A-Z0-9-]+))?,? (WEATHERFORD), (?:TX|TEXAS)(?: (7608[5-8]))?$/.exec(line)
  const missing = /\b(?:TEST|UNKNOWN|UNNAMED|UNASSIGNED|TBD|T B D|MISSING|PENDING|NULL|NONE|INVALID|VACANT|UNAVAILABLE|NA|N A|NO ADDRESS|NO NAME|NOT ASSIGNED|CONFIDENTIAL|REDACTED|UNK|MULTIPLE|VARIOUS|X+)\b/
  if (!match || !/[A-Z]/.test(match[3]) || missing.test(line.replaceAll('.','')) || /^9{5,}/.test(match[1]) ||
      !interstate && /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX|[NSEW]|ST|RD|DR|LN|CT)\b/.test(match[3]) || /^0+$/.test(match[5]))
    throw invalidSourceRecord;
  const [,number,pre,name,suffix,unit,city,zip] = match
  const address = { country_code:'US', state_code:'TX', county_name:'Parker', city_name:city,
    postal_code:zip || null, plus_four_postal_code:null, street_number:number, street_name:name,
    street_pre_directional_text:pre || null, street_post_directional_text:null,
    street_suffix_type:suffix ? suffix[0]+suffix.slice(1).toLowerCase() : null, unit_identifier:unit || null, route_number:interstate?.[4] || null }
  const work = f['Case Name'] || ''
  const action = category[2] || (/\b(?:change out|re- ?roof|replacement)\b/i.test(work) ? 'Replacement' :
    /\bupgrade\b/i.test(work) ? 'Alteration' : null)
  const improvement = { permit_number:id, application_received_date:applied, permit_issue_date:date,
    fee:Number(fee.replaceAll(',','')), improvement_type:category[1], improvement_action:action,
    improvement_status:f.Status === 'Finaled' ? 'Completed' : 'Permitted', completion_date:null, contractor_type:null }
  return { address, improvement, parcel:{ parcel_identifier:f.Parcel } }
}

async function mapPreparedRecord({ input, readCapture, readCaptureBytes, writeJson, writeRelationship }) {
  const [index, report, extra] = input.captures.captures
  const issued = /^issued-(\d{4}-\d\d-\d\d)$/.exec(report?.name)?.[1]
  const id = input.captures.request_identifier
  const matches = (cap, url) => cap.request.method === 'GET' && cap.request.url === url &&
    !Object.keys(cap.request.multiValueQueryString || {}).length
  if (input.captures.sourceUrl !== archive || extra || index?.name !== 'archive' || !validDate(issued) || !numberPattern.test(id) ||
      !matches(index, archive) || !matches(report, reportURL(await readCapture('archive'), issued.slice(0, 7))))
    throw Error('Expected the Weatherford archive and linked monthly PDF')
  const records = parse(await readCaptureBytes(report.name), issued.slice(0, 7))
  const { address, improvement, parcel } = selected(records, id, issued)
  let n = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++n, type, from, to })
  const source = 'source_http_request'
  for (const [name, cap] of [[source, report], ['source_http_request_archive', index]]) {
    await writeJson(name, cap.request)
    await link('source_http_request_has_source_document', name, input.capture_documents[cap.name])
  }
  for (const [key, data] of [['property_improvement', improvement], ['parcel', parcel], ['normalized_address', address],
    ['file', { name: 'Weatherford building permit report ' + issued.slice(0, 7), original_url: report.request.url,
      file_format: 'pdf', document_type: 'BuildingPermit' }]]) {
    await writeJson(key, data)
    await link(key + '_has_source_http_request', key, source)
  }
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
