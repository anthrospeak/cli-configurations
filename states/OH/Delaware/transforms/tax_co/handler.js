const valid = id => typeof id === 'string' && /^(?!0{14}|888888|999999)\d{14}$/.test(id)
const clean = v => String(v ?? '').toUpperCase().trim().replace(/\s+/g, ' ')
const bad = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || bad.test(city))) ||
      (zip !== null && !/^43\d{3}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid Delaware County property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const route = /^(STATE ROUTE|US HIGHWAY|COUNTY ROAD) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const suffix = route ? null : suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!route && !suffix) throw Error('Unrecognized street suffix or unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw invalidSourceRecord;
  return {street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: route?.[2] || null,
    city_name: city, postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'OH', county_name: 'Delaware', country_code: 'US'}
}

const root = 'https://co.delaware.oh.us/'
function row(html, id) {
  const matches = [...html.matchAll(/<tr><td>([0-9-]+)<\/td><td>[^<]*<\/td><td>([^<]*)<\/td><td[^>]*><span[^>]*onclick=gen\('([0-9-]+)'\)>Generate Bill<\/span>/g)]
  const [part, address, printed] = matches[0]?.slice(1) || []
  if (!valid(id) || matches.length !== 1 || !/id=xresult value=1\s*>/.test(html) ||
      !/^\d{3}-\d{3}-\d{2}-\d{3}-\d{3}$/.test(part) || part !== printed ||
      part.replaceAll('-', '') !== id) throw invalidSourceRecord;
  site(clean(address))
  return {part, line: clean(address)}
}

// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if (
    (bytes[0] & 15) !== 8 ||
    bytes[0] > 120 ||
    bytes[1] & 32 ||
    (bytes[0] * 256 + bytes[1]) % 31
  )
    throw Error('Bad zlib header')
  let pos = 16
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page')
    const i = pos >> 3,
      offset = pos & 7
    pos += n
    return (
      ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) &
      ((1 << n) - 1)
    )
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
    if (out.length >= 262144 || c === undefined)
      throw Error('Invalid or oversized statement page')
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
        Array.from({ length: 288 }, (_, i) =>
          i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8,
        ),
      )
      distance = tree(Array(32).fill(5))
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4
      const sizes = []
      for (const i of [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
      ].slice(0, nc))
        sizes[i] = bits(3)
      const symbol = tree(sizes),
        lengths = []
      while (lengths.length < nl + nd) {
        const k = symbol()
        if (k < 16) lengths.push(k)
        else {
          const n =
            k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7)
          for (let i = 0; i < n; i++)
            lengths.push(k === 16 ? lengths[lengths.length - 1] : 0)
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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51,
          59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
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
  for (let i = 0; i < bytes.length; i += 4096)
    s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return s
}


// The Treasurer's one-page receipt flattens each field into a PDF Form
// XObject. Follow the page's actual Do operations and field coordinates.
// IDs and positions are checked independently of the order of PDF objects.
function receipt(bytes, id, hit) {
  const pdf = binary(bytes)
  if (!pdf.startsWith('%PDF-') || !/%%EOF\s*$/.test(pdf) ||
      (pdf.match(/\/Type\/Page\b/g) || []).length !== 1)
    throw Error('Expected a complete one-page Delaware County tax receipt')
  const page = pdf.match(/<<\/Contents\[([\d R]+)\]\/CropBox\[0 0 600 776\].*?\/Type\/Page>>/s)
  if (!page) throw Error('Unrecognized tax receipt layout')
  function stream(n) {
    const start = '\n' + n + ' 0 obj\n'
    const i = pdf.indexOf(start)
    if (i < 0 || i !== pdf.lastIndexOf(start)) throw Error('Missing or duplicate bill object')
    const header = pdf.slice(i + start.length, i + start.length + 700).match(/^<<[^\n]+?>>stream\n/)
    const size = Number(header?.[0].match(/\/Length (\d+)/)?.[1])
    if (!header?.[0].includes('/Filter/FlateDecode') || !size || size > 150000)
      throw Error('Unsupported bill stream')
    const offset = i + start.length + header[0].length
    if (!pdf.startsWith('\nendstream', offset + size)) throw Error('Truncated tax receipt')
    return inflate(bytes.slice(offset,offset + size))
  }
  const operations = [...page[1].matchAll(/(\d+) 0 R/g)].map(m => stream(m[1])).join('\n')
  const printed = [...operations.matchAll(/<([0-9A-Fa-f]{2})> Tj/g)].map(m =>
    String.fromCharCode(parseInt(m[1],16))).join('')
  const years = [...printed.matchAll(/REAL ESTATE TAXES FOR 2ND HALF (20\d\d)/g)]
  if (years.length !== 1 || !printed.includes('Delaware County Treasurer') ||
      !printed.includes('CALCULATION OF TAXES')) throw invalidSourceRecord;
  const fields = new Map()
  for (const m of operations.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) cm \/(Xi\d+) Do/g)) {
    const refs = [...page[0].matchAll(new RegExp('/' + m[3] + ' (\\d+) 0 R','g'))]
    if (refs.length !== 1) throw Error('Ambiguous tax field')
    const data = stream(refs[0][1])
    const pieces = [...data.matchAll(/\(((?:\\.|[^()\\])*)\)Tj/g)]
    if (pieces.length !== (data.match(/Tj/g) || []).length || data.includes('TJ'))
      throw Error('Unsupported receipt text encoding')
    const key = m[1] + ',' + m[2]
    if (fields.has(key)) throw Error('Overlapping bill fields')
    fields.set(key, pieces.map(p => p[1].replace(/\\([()\\])/g,'$1')).join(' ').trim())
  }
  function at(xy) {
    if (!fields.has(xy)) throw Error('Missing bill field ' + xy)
    return fields.get(xy)
  }
  const line = at('342.96,575.17')
  if (at('396.22,681.73') !== hit.part || at('430.23,209.79') !== hit.part ||
      at('15.92,32.46') !== '*' + id + '*' ||
      !line.startsWith('PROPERTY ADDRESS: ') || clean(line.slice(18)) !== hit.line ||
      [...fields.values()].filter(v => v.includes('PROPERTY ADDRESS:')).length !== 1 ||
      at('406.18,662.34') !== at('82.5,199.95'))
    throw invalidSourceRecord;
  const [land, building, total, rate] = ['97.1,303.29','97.1,290.97','97.1,278.75','439.96,555'].map(at)
  if (![land,building,total].every(v => /^\d{1,12}$/.test(v)) || +land + +building !== +total ||
      !/^\d{1,3}(?:\.\d+)?$/.test(rate)) throw Error('Invalid bill totals or rate')
  const legal = at('400.09,605')
  return {legal:legal || null, address:site(clean(line.slice(18))),
    tax:{tax_year:Number(years[0][1]), property_land_amount:+land, property_building_amount:+building,
      property_assessed_value_amount:+total, millage_rate:+rate, monthly_tax_amount:null,
      period_start_date:null, period_end_date:null}}
}

async function mapPreparedRecord({input, readCapture, readCaptureBytes, writeJson, writeRelationship}) {
  const captures = input.captures.captures
  if (captures.map(c => c.name).join() !== 'search,generate,bill') throw invalidSourceRecord;
  const [s,g,b] = captures.map(c => c.request)
  const id = /^var1=(\d{14})$/.exec(s.body)?.[1]
  const hit = row(await readCapture('search'), id)
  if (s.method !== 'POST' || s.url !== root + 'tb/results.asp' || g.method !== 'POST' ||
      g.url !== root + 'tb/gen.asp' || g.body !== 'var1=' + hit.part ||
      await readCapture('generate') !== 'OK' || b.method !== 'GET' ||
      b.url !== root + 'court/files/' + hit.part + '.pdf')
    throw Error('Conflicting bill requests')
  const {address, tax, legal} = receipt(await readCaptureBytes('bill'),id,hit)
  const link = (type, from, to) => writeRelationship({type,from,to,name:'rel_' + from + '_' + to})
  for (const {name,request} of captures) {
    const ref = 'source_http_request_' + name
    await writeJson(ref, request)
    await link('source_http_request_has_source_document',ref,input.capture_documents[name])
  }
  async function emit(type, value, sources = ['bill']) {
    await writeJson(type, value)
    for (const name of sources) await link(type + '_has_source_http_request',type,'source_http_request_' + name)
  }
  await emit('property', {parcel_identifier:id, property_type:'LandParcel',
    property_legal_description_text:legal}, ['search','bill'])
  await emit('normalized_address',address,['search','bill'])
  await emit('location',{township:null, range:null, section:null, block:null, lot:/^LOT (\d+)\b/.exec(legal)?.[1]})
  await emit('tax',tax)
  await emit('tax_authority',{authority_name:'Delaware County Treasurer',
    authority_category:'County',authority_account_identifier:null})
  await emit('file',{name:'Delaware County ' + tax.tax_year + ' second half receipt ' + hit.part,
    original_url:b.url},['generate','bill'])
  await link('property_has_address','property','normalized_address')
  await link('property_has_location','property','location')
  await link('property_has_tax','property','tax')
  await link('property_has_file','property','file')
  await link('property_has_tax_authority','property','tax_authority')
  await link('tax_has_authority','tax','tax_authority')
  await link('tax_has_file','tax','file')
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
