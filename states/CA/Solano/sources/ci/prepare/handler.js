// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1)
  }
  function tree(lengths) {
    const codes = []
    let code = 0
    for (let len = 1; len <= 15; len++) {
      const table = []
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i
      })
      codes[len] = table
      code *= 2
    }
    return () => {
      let n = 0
      for (let i = 1; i <= 15; i++) {
        n = n * 2 + bits(1)
        if (codes[i][n] !== undefined) return codes[i][n]
      }
      throw Error('Invalid PDF Huffman code')
    }
  }
  const out = []
  function append(c) {
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized statement page')
    out.push(c)
  }
  let final
  do {
    final = bits(1)
    const type = bits(2)
    if (type === 3) throw Error('Reserved block type')
    if (!type) {
      pos = (pos + 7) & ~7
      let n = bits(16)
      if (bits(16) !== 65535 - n) throw Error('Stored block length')
      while (n--) append(bits(8))
      continue
    }
    let literal, distance
    if (type === 1) {
      literal = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      )
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
        }
      }
      literal = tree(lengths.slice(0, nl))
      distance = tree(lengths.slice(nl))
    }
    for (;;) {
      const k = literal()
      if (k === 256) break
      if (k < 256) {
        append(k)
        continue
      }
      if (k > 285) throw Error('Invalid length')
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra)
      for (let i = 0; i < size; i++) append(out[out.length - back])
    }
  } while (!final)
  let a = 1,
    b = 0
  for (const c of out) {
    a = (a + c) % 65521
    b = (b + a) % 65521
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed')
  return binary(out)
}

function binary(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}

// Other editions use CID fonts and place adjacent columns in one TJ array.
// Accept only an unambiguous ToUnicode table and explicit column gaps.
function mappedStrings(pdf, bytes, pages) {
  const glyphs = new Map()
  for (const [,table] of pdf.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [,code,v] of table.matchAll(/<([A-F0-9]{4})>\s*<([A-F0-9]{4})>/gi)) {
      const char = String.fromCharCode(parseInt(v,16))
      if (glyphs.has(code) && glyphs.get(code) !== char) throw Error('Conflicting PDF character maps')
      glyphs.set(code,char)
    }
  }
  if (!glyphs.size || Number(pdf.match(/\/Count\s+(\d+)/)?.[1]) !== pages.size)
    throw Error('Unsupported Benicia PDF')
  const strings = []
  for (const refs of pages) {
    let text = ''
    for (const [,id] of refs.matchAll(/(\d+) 0 R/g)) {
      const start = pdf.indexOf('\n' + id + ' 0 obj\n')
      const match = /^\n\d+ 0 obj\s*<<\s*\/Filter \/FlateDecode\s*\/Length (\d+)\s*>>\s*stream\r?\n/.exec(pdf.slice(start))
      if (!match) throw Error('Missing page stream')
      const pos = start + match[0].length
      text += inflate(bytes.slice(pos,pos + Number(match[1])))
    }
    const cells = [...text.matchAll(/Tm\s+\[([^\]]+)\] TJ/g)]
    if (!cells.length || cells.length !== text.split('BT').length - 1) throw Error('Unsupported PDF text')
    for (const [,cell] of cells) {
      for (const fragment of cell.split(/-\d{3,}\.\d+/)) {
        let s = ''
        for (const [,key] of fragment.matchAll(/<([^>]+)>/g)) {
          if (!glyphs.has(key)) throw Error('Unknown PDF character')
          s += glyphs.get(key)
        }
        if (s.trim()) strings.push(s)
      }
    }
  }
  return strings
}
const origin = 'https://www.ci.benicia.ca.us'
const directory = '/vertical/sites/%7BF991A639-AAED-4E1A-9735-86EA195E2C8D%7D/uploads/'
const months = 'January February March April May June July August September October November December'.split(' ')
const permit = /^[A-Z]{1,6}-\d{2}-\d+$/
const day = s => new Date(s).toISOString().slice(0,10)
function date(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)(?: (?:[01]?\d|2[0-3]):[0-5]\d)?$/.exec(text)
  if (!m) throw Error('Invalid permit timestamp')
  const d = m[3] + '-' + m[1].padStart(2,'0') + '-' + m[2].padStart(2,'0')
  if (day(d) !== d) throw Error('Invalid calendar day')
  return d
}
function path(month) {
  if (typeof month !== 'string' || !/^20\d\d-(?:0[1-9]|1[0-2])$/.test(month))
    throw Error('Invalid issued month')
  return directory + months[Number(month.slice(5)) - 1] + '_Issued_Report.pdf'
}
// The city's Excel PDF exporter splits a page into adjacent deflated content
// streams, sometimes even splitting a single text operator. Ignore font files.
function report(bytes, month) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')) throw Error('Incomplete PDF')
  const pages = new Set()
  for (const [,refs] of pdf.matchAll(/\/Contents\s*(\[[\d R\s]+\]|\d+ 0 R)/g)) pages.add(refs.replace(/\[ +/,'[').replace(/ +\]/,']'))
  const strings = pdf.includes('beginbfchar') ? mappedStrings(pdf,bytes,pages) : literalStrings(pdf,bytes,pages)
  return parseRows(strings,month)
}
function literalStrings(pdf,bytes,pages) {
  if (!pages.size || !/\/N \d+\//.test(pdf) || Number(pdf.match(/\/N (\d+)\//)[1]) !== pages.size)
    throw Error('Unsupported Benicia PDF layout')
  const strings = []
  for (const refs of pages) {
    let text = ''
    for (const [,id] of refs.matchAll(/(\d+) 0 R/g)) {
      const start = pdf.indexOf('\r' + id + ' 0 obj\r')
      const match = /^\r\d+ 0 obj\r<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/.exec(pdf.slice(start))
      if (!match) throw Error('Missing Benicia report stream')
      const pos = start + match[0].length
      text += inflate(bytes.slice(pos,pos + Number(match[1])))
    }
    if (!text.includes('BT') || !text.includes('ET') || /<\w+>/.test(text)) throw Error('Unsupported text encoding')
    for (const m of text.matchAll(/\(((?:\\.|[^\\()])*)\)/g))
      strings.push(m[1].replace(/\\([()\\])/g,'$1'))
  }
  return strings
}
function parseRows(strings,month) {
  if (strings.slice(0,6).join('|') !== 'Record #|Record Type|Mbl|Date Submitted|Permit/License Issued Date|Address')
    throw Error('Unexpected report columns')
  const offsets = strings.flatMap((v,i) => permit.test(v) ? [i] : [])
  if (!offsets.length || strings.filter(v => /^(?:Residential|Commercial)$/.test(v)).length !== offsets.length ||
      new Set(offsets.map(i => strings[i])).size !== offsets.length) throw Error('Ambiguous permit rows')
  return offsets.map((start,i) => {
    const row = strings.slice(start,offsets[i+1])
    if (/^\d{1,2}\//.test(row[2])) row.splice(2,0,'')
    const [number,type,parcel,submitted,issued] = row
    const applied = date(submitted), approved = date(issued)
    let line = row[5]
    if (!/, CA \d{5}$/.test(line)) line += row[6]
    const category = row.findIndex(v => /^(Commercial|Residential)$/.test(v))
    const money = row.findIndex(v => /^\s*\$/.test(v))
    if (!/Permit/.test(type) || !/^(?:0|\d{8,10})?$/.test(parcel) ||
        (month && !approved.startsWith(month + '-')) || applied > approved || money < 6 || category <= money ||
        category >= row.length - 1 || !/, Benicia, CA 9\d{4}$/.test(line))
      throw Error('Unexpected Benicia permit row ' + number)
    const contractor = row.slice(money+1,category).filter(s => s.trim())
    const phone = /^\(\d{3}\) \d{3} \d{4}$/.test(contractor.at(-1)) ? contractor.pop() : null
    return {number,type,parcel,applied,approved,line,contractor:contractor.join('').trim(),phone,
      category:row[category],subtype:row.slice(category+1).join('').trim()}
  })
}
async function get(tools, path) {
  const reply = await tools.http.get(origin + path)
  if (reply.status !== 200) throw Error('Benicia HTTP ' + reply.status)
  return reply
}
export async function list({from,to,params,tools}) {
  if (Object.keys(params ?? {}).length || [from,to].some(d => typeof d !== 'string' ||
      !/^20\d\d-\d\d-\d\d$/.test(d) || day(d) !== d) || from > to)
    throw Error('Expected inclusive issue dates only')
  const index = (await get(tools,'/issuedpermits')).text()
  const rows = []
  for (let date = new Date(from.slice(0,7) + '-01'); day(date) <= to; date.setUTCMonth(date.getUTCMonth()+1)) {
    const month = day(date).slice(0,7), file = path(month)
    const label = months[date.getUTCMonth()] + ' ' + month.slice(0,4) + ' Issued Permits Report'
    if (![...index.matchAll(/href="([^"]+)"[^>]*>([^<]+)<\/a>/gi)].some(m =>
      m[1].replace('&#xA;','').trim() === file && m[2].trim() === label)) throw Error('Missing published report ' + month)
    for (const r of report((await get(tools,file)).body,month))
      if (r.approved >= from && r.approved <= to) rows.push({request_identifier:r.number,month})
  }
  return {rows,listed_count:rows.length}
}
export async function fetch({input,params,tools}) {
  if (Object.keys(params ?? {}).length || Object.keys(input ?? {}).sort().join() !== 'month,request_identifier' ||
      typeof input.request_identifier !== 'string' || !permit.test(input.request_identifier))
    throw Error('Only a Benicia permit list row is accepted')
  const pdf = await get(tools,path(input.month))
  if (!report(pdf.body,input.month).some(r => r.number === input.request_identifier))
    throw Error('Permit absent from issued report')
  await tools.capture.save('report',pdf)
}
