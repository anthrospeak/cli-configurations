const valid = id => typeof id === 'string' && /^(?!0{10}|9{10})\d{10}$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const placeholder = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || placeholder.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city))) ||
      (zip !== null && !/^4\d{4}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown suffix or unmarked unit')
  parts.pop()
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: city,
    postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Fairfield', state_code: 'OH', country_code: 'US'
  }
}

// Fairfield County Auditor CAMA download. The directory and each complete
// ZIP member are captured as received (HTTP 206). No reconstructed CSVs.
const url = 'https://share.pivotpoint.us/oh/fairfield/cama/fairfieldaa407.zip'
const u16 = (b,i) => b[i] | b[i+1] << 8
const u32 = (b,i) => u16(b,i) + 65536 * u16(b,i+2)
const ascii = b => String.fromCharCode(...b)
function directory(b) {
  const end = b.length - 22
  if (end < 0 || u32(b,end) !== 0x06054b50 || u32(b,end+4) || u16(b,end+20))
    throw Error('Expected single-disk CAMA ZIP')
  const start = u32(b,end+16)
  let p = end - u32(b,end+12)
  const entries = new Map()
  let previous
  while (p < end) {
    if (p < 0 || u32(b,p) !== 0x02014b50) throw Error('Invalid ZIP directory')
    const width = u16(b,p+28)
    const name = ascii(b.subarray(p+46,p+46+width))
    const entry = {offset:u32(b,p+42), size:u32(b,p+24), compressed:u32(b,p+20), crc:u32(b,p+16)}
    if (entries.has(name) || (previous && previous.offset >= entry.offset))
      throw Error('Duplicate or out-of-order member')
    if (previous) previous.end = entry.offset
    entries.set(name, entry)
    previous = entry
    p += 46 + width + u16(b,p+30) + u16(b,p+32)
  }
  if (!previous || entries.size !== u16(b,end+10) || p !== end) throw Error('Incomplete ZIP')
  previous.end = start
  return {entries, total:start + end - (end - u32(b,end+12)) + 22}
}

// Bounded raw DEFLATE (RFC 1951). Stock Elephant has no node:zlib.
function inflate(bytes, length) {
  const out = new Uint8Array(length)
  let pos = 0, written = 0
  function bits(n) {
    const p = pos >> 3, shift = pos & 7
    pos += n
    if (pos > bytes.length * 8) throw Error('Truncated stream')
    return ((bytes[p] | bytes[p+1] << 8 | bytes[p+2] << 16) >>> shift) & ((1 << n)-1)
  }
  function tree(lengths) {
    const width = Math.max(...lengths)
    const table = new Uint16Array(1 << width)
    let code = 0
    for (let size=1; size<=width; ++size) {
      lengths.forEach((n,symbol) => {
        if (size !== n) return
        if (code >= 1 << n) throw Error('Oversubscribed tree')
        let rev = 0
        for (let j=0; j<n; ++j) rev = rev*2 + ((code >> j) & 1)
        for (let j=rev; j<table.length; j+=1<<n) table[j] = (symbol << 4) | n
        ++code
      })
      code *= 2
    }
    return () => {
      const i = pos >> 3
      const value = table[((bytes[i] | bytes[i+1]<<8 | bytes[i+2]<<16) >>> (pos & 7)) & (table.length-1)]
      pos += value & 15
      if (!value || pos > bytes.length * 8) throw Error('Invalid prefix code')
      return value >> 4
    }
  }
  const base = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258]
  let final
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 3) throw Error('Reserved block')
    if (!type) {
      pos = (pos+7) & ~7
      let n = bits(16)
      if (bits(16) !== 65535-n || written+n > length) throw Error('Stored block length')
      while (n--) out[written++] = bits(8)
      continue
    }
    let literal, distance
    if (type === 1) {
      literal = tree(Array.from({length:288}, (_,i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8))
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5)+257, nd = bits(5)+1, nc = bits(4)+4
      const sizes = Array(19).fill(0)
      for (const i of [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15].slice(0,nc)) sizes[i]=bits(3)
      const symbol = tree(sizes), lengths = []
      while (lengths.length < nl+nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          if (k === 16 && !lengths.length) throw Error('Bad repeat')
          const n = k === 16 ? 3+bits(2) : k === 17 ? 3+bits(3) : 11+bits(7)
          for (let i=0;i<n;i++) lengths.push(k === 16 ? lengths.at(-1) : 0)
        }
      }
      if (lengths.length !== nl+nd) throw Error('Invalid Huffman lengths')
      literal = tree(lengths.slice(0,nl))
      distance = tree(lengths.slice(nl))
    }
    for (;;) {
      const k = literal()
      if (k === 256) break
      if (k < 256) {
        if (written >= length) throw Error('Member overrun')
        out[written++] = k
        continue
      }
      if (k > 285) throw Error('Bad length code')
      const size = base[k-257]+bits(k === 285 ? 0 : Math.max(0,((k-257)>>2)-1))
      const d = distance(), extra = (d>>1)-1
      const back = d < 4 ? d+1 : 1+((2+(d & 1)) << extra)+bits(extra)
      if (d > 29 || back > written || written+size > length) throw Error('Bad back reference')
      const end = written+size
      while (written < end) {
        out[written] = out[written-back]
        ++written
      }
    }
  } while (!final)
  if (written !== length || Math.ceil(pos/8) !== bytes.length) throw Error('Member length mismatch')
  return out
}

function contents(b, entry, name) {
  const p = 30+u16(b,26)+u16(b,28)
  if (!entry || b.length !== entry.end-entry.offset || u32(b,0) !== 0x04034b50 ||
      u16(b,6) !== 0 || u16(b,8) !== 8 || u32(b,14) !== entry.crc ||
      u32(b,18) !== entry.compressed || u32(b,22) !== entry.size || entry.size > 80*1024*1024 ||
      p+entry.compressed !== b.length || ascii(b.subarray(30,30+u16(b,26))) !== name)
    throw Error('Conflicting ZIP member ' + name)
  const out = inflate(b.subarray(p), entry.size)
  const table = new Uint32Array(256)
  for (let i=0;i<256;i++) {
    let c = i
    for (let j=0;j<8;j++) c = (c>>>1) ^ ((c&1) ? 0xedb88320 : 0)
    table[i] = c
  }
  let crc = -1
  for (let i=0;i<out.length;i++) crc = (crc>>>8) ^ table[(crc ^ out[i]) & 255]
  if ((~crc >>> 0) !== entry.crc) throw Error('CAMA member checksum failed')
  let text = ''
  for (let i=0;i<out.length;i+=8192) text += ascii(out.subarray(i,i+8192))
  return text
}

function cells(line) {
  const row = []
  const re = /(?:"((?:[^"]|"")*)"|([^",]*))(?:,|$)/y
  let i = 0
  do {
    const m = re.exec(line)
    if (!m) throw Error('Malformed CAMA record')
    row.push(m[1] === undefined ? m[2] : m[1].replace(/""/g,'"'))
    i = re.lastIndex
    if (!m[0].endsWith(',')) break
  } while (i <= line.length)
  return row
}
function records(text, select) {
  const end = text.indexOf('\r\n')
  const header = cells(text.slice(0,end)).map(v => v.trim())
  if (end < 0 || header[0] !== 'PARID' || new Set(header).size !== header.length) throw Error('Unexpected table')
  const rows = []
  let pos = end+2
  while (pos < text.length) {
    const next = text.indexOf('\r\n',pos)
    if (next < 0) throw Error('Truncated CAMA row')
    const line = text.slice(pos,next)
    if (select(line)) {
      const values = cells(line)
      if (values.length !== header.length) throw Error('Incomplete CAMA row')
      rows.push(Object.fromEntries(header.map((k,i) => [k,values[i]])))
    }
    pos = next+2
  }
  return rows
}
// Only numbered Lancaster construction permits carrying their own job site.
// PERMIT.DAT also includes occupancy records, tips, and assessment work notes.
const members = ['PERMIT.DAT']
function calendar(day) {
  if (typeof day !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(day) ||
      new Date(day).toISOString().slice(0,10) !== day) throw invalidSourceRecord;
  return day
}
function select(tables, selector) {
  const listing = typeof selector === 'object'
  const rows = records(tables['PERMIT.DAT'],line => /^"\d+","000","(?:\d\d-)?LAN(?:FIRE)?\d+"/.test(line))
  const results = [], seen = new Set()
  for (const r of rows) {
    if (!valid(r.PARID) || r.JUR !== '000' || !/^(?:\d\d-)?LAN(?:FIRE)?(?!0+$)\d+$/.test(r.NUM) ||
        r.ADRADD || !/^[1-9]\d*$/.test(r.ADRNO) || !r.ADRSTR || !r.ADRSUF || !r.NOTE1 ||
        /\b(?:OCCUPANCY|NO PERMIT|VOID|CANCELLED|DENIED)\b/.test(r.NOTE1) || r.WHY === 'OCCU') continue
    const m = /^(\d\d)-([A-Z]{3})-(\d\d)$/.exec(r.PERMDT)
    if (!m) continue
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m[2])+1
    const day = calendar('20'+m[3]+'-'+String(month).padStart(2,'0')+'-'+m[1])
    if (day > new Date().toISOString().slice(0,10)) continue
    const note = [r.NOTE1,r.NOTE2,r.NOTE3,r.USER3].join(' ')
    const type = /SOLAR|PHOTOVOLTAIC|\bPV\b/.test(note) ? 'Solar' :
      /HEAT PUMP|FURNACE|AIR CONDITION/.test(note) ? 'MechanicalHVAC' :
      /FIRE SUPPRESSION/.test(note) ? 'FireProtectionSystem' :
      ({DWG:'ResidentialConstruction',ALTER:'GeneralBuilding',DEMO:'Demolition',
        COMM:'CommercialConstruction',ADD:'BuildingAddition','A/C':'MechanicalHVAC'})[r.WHY]
    if (!type) continue
    const line = [r.ADRNO,r.ADRDIR,r.ADRSTR,r.ADRSUF,r.ADRSUF2].filter(Boolean).join(' ')
    const address = site(clean(line))
    if (address.street_name !== clean(r.ADRSTR) || address.street_number !== r.ADRNO ||
        address.street_suffix_type.toUpperCase() !== clean(r.ADRSUF) ||
        address.street_pre_directional_text !== (clean(r.ADRDIR)||null) ||
        address.street_post_directional_text !== (clean(r.ADRSUF2)||null) || address.unit_identifier)
      throw invalidSourceRecord;
    const key = r.PARID+'-'+r.NUM.toLowerCase()+'-'+day
    if (seen.has(key)) throw Error('Duplicate permit record')
    seen.add(key)
    if (listing ? day < selector.from || day > selector.to : key !== selector) continue
    const row = {parcel_id:r.PARID,permit_number:r.NUM,permit_date:day}
    const action = /REPLAC(E|EMENT)/.test(note) ? 'Replacement' : /\bNEW\b/.test(note) ? 'New' :
      ({ALTER:'Alteration',ADD:'Addition',DEMO:'Remove'})[r.WHY]
    results.push({key,address,row,permit:{permit_number:r.NUM,permit_issue_date:day,
      improvement_type:type,improvement_action:action,improvement_status:null,
      contractor_type:null,completion_date:null}})
  }
  if (listing) return results.map(x => x.row)
  if (results.length !== 1) throw Error('Unlisted or conflicting permit')
  return results[0]
}

async function mapPreparedRecord({input, readCaptureBytes, writeJson, writeRelationship}) {
  const items = input.captures.captures
  const key = items[0]?.name.match(/^directory-([a-z0-9-]+)$/)?.[1]
  if (!key || items.length !== members.length+1 || items.some(({request:r}) =>
      r.method !== 'GET' || r.url !== url || Object.keys(r).length !== 2))
    throw Error('Unexpected CAMA request or capture count')
  const {entries} = directory(readCaptureBytes(items[0].name))
  const tables = {}
  for (const [i,name] of members.entries()) {
    const cap = name.split('.')[0].toLowerCase()+'-'+key
    if (items[i+1].name !== cap) throw Error('Conflicting selection')
    tables[name] = contents(readCaptureBytes(cap), entries.get(name), name)
  }
  const result = select(tables, key)
  if (result.key !== key) throw Error('Conflicting record')
  const link = (type,from,to) => writeRelationship({type,from,to,name:'rel_'+from+'_'+to})
  async function emit(type,value,name=type) {
    await writeJson(name,value)
    await link(type+'_has_source_http_request',name,'source_http_request')
  }
  await writeJson('source_http_request',items[0].request)
  for (const item of items)
    await link('source_http_request_has_source_document','source_http_request',input.capture_documents[item.name])
  await emit('normalized_address',result.address)
  await emit('file',{name:'Fairfield County Auditor CAMA '+members.join(' and '),original_url:url})
  await emit('parcel',{parcel_identifier:result.row.parcel_id})
  await emit('property_improvement',result.permit)
  await link('property_improvement_has_address','property_improvement','normalized_address')
  await link('property_improvement_has_file','property_improvement','file')
  await link('parcel_has_property_improvement','parcel','property_improvement')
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
