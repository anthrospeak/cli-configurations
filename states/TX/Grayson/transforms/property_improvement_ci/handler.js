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

// Sherman publishes an archive of monthly issue reports. Resolve the link
// from its month label, including when verifying the two offline captures.
const origin = 'https://www.ci.sherman.tx.us'
const archive = origin + '/Archive/49'
const numberPattern = /^\d{6}-\d{4}-[A-Z]{4}$/
function reportURL(html, month) {
  const matches = [...html.matchAll(/<a\b[^>]* href="(\/Archive\/ViewFile\/Item\/\d+)"[^>]*>\s*(\d{4}-\d\d) Building Permit Report\s*<\/a>/gi)]
    .filter(m => m[2] === month)
  if (matches.length !== 1 || /sessionid=|access_token|__RequestVerificationToken|<input[^>]*(?:csrf|password|token)/i.test(html))
    throw Error('Missing, ambiguous or restricted Sherman archive entry')
  return origin + matches[0][1]
}

function iso(raw) {
  const m = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(raw)
  const day = m && [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  if (!validDate(day)) throw Error('Invalid permit date')
  return day
}

// Decode only the archive's spreadsheet PDF layout. Resolve each page's
// local font names, since F1 on later pages is F2 on the first page.
function pages(bytes) {
  if (bytes.length > 4000000) throw Error('Oversize issue report')
  function latin(data) {
    let result = ''
    for (let n = 0; n < data.length; n += 4096)
      result += String.fromCharCode(...data.subarray(n, n + 4096))
    return result
  }
  const pdf = latin(bytes)
  if (!pdf.startsWith('%PDF-1.7') || !pdf.trimEnd().endsWith('%%EOF') || pdf.includes('/Encrypt'))
    throw Error('Expected public PDF')
  const objects = new Map()
  const pattern = /\n(\d+) 0 obj\n/g
  for (let m; (m = pattern.exec(pdf)); ) {
    const start = pattern.lastIndex
    const end = pdf.indexOf('\nendobj', start)
    if (end < 0 || objects.has(m[1])) throw Error('Ambiguous PDF object')
    objects.set(m[1], { body: pdf.slice(start, end), start })
    pattern.lastIndex = end + 7
  }
  const object = id => {
    if (!objects.has(id)) throw invalidSourceRecord;
    return objects.get(id).body
  }
  const tree = /\/Count (\d+)\n\/Kids \[ ([\d R]+) \]\n\/Type \/Pages/.exec(pdf)
  const kids = tree && [...tree[2].matchAll(/(\d+) 0 R/g)]
  if (!kids?.length || kids.length !== +tree[1] || kids.length !== pdf.match(/\/Type \/Page\n/g)?.length)
    throw Error('Incomplete PDF page tree')
  return kids.map(([, id]) => {
    const page = object(id)
    const resource = object(/\/Resources (\d+) 0 R/.exec(page)?.[1])
    const fonts = new Map()
    for (const [, name, ref] of resource.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
      const cmap = object(/\/ToUnicode (\d+) 0 R/.exec(object(ref))?.[1])
      const block = /(\d+) beginbfchar ([^]*?) endbfchar/.exec(cmap)
      const glyphs = new Map()
      for (const [, code, ch] of block[2].matchAll(/<([A-F0-9]{4})> <([A-F0-9]{4})>/g))
        glyphs.set(code, String.fromCharCode(parseInt(ch, 16)))
      if (glyphs.size !== +block[1]) throw Error('Invalid font map')
      fonts.set(name, glyphs)
    }
    const ref = /\/Contents \[ (\d+) 0 R \]/.exec(page)?.[1]
    const stream = object(ref)
    const header = /^<<\n\/Filter \/FlateDecode\n\/Length (\d+)\n>>\nstream\n/.exec(stream)
    if (!header || stream.slice(header[0].length + Number(header[1])) !== '\nendstream')
      throw Error('Truncated report page')
    const start = objects.get(ref).start + header[0].length
    const packed = bytes.subarray(start, start + Number(header[1]))
    const raw = inflate(packed)
    let a = 1, b = 0
    for (const byte of raw) {
      a = (a + byte) % 65521
      b = (b + a) % 65521
    }
    if (new DataView(packed.buffer, packed.byteOffset).getUint32(packed.length - 4) !== 65536 * b + a)
      throw Error('Damaged PDF content')
    const content = latin(raw)
    const cells = []
    for (const [, font, x, y, data] of content.matchAll(/\/(F\d+) [\d.]+ Tf\n1 0 0.000000 -1 ([\d.]+) ([\d.]+) Tm\n\[([^\n]+)\] TJ/g)) {
      let text = ''
      if (!/^(?:<[\dA-F]{4}>|[-.\d])+$/.test(data)) throw Error('Unsupported text encoding')
      for (const [, code] of data.matchAll(/<([\dA-F]{4})>/g)) {
        const ch = fonts.get(font)?.get(code)
        if (!ch) throw Error('Unknown report glyph')
        text += ch
      }
      cells.push({ x: Math.round(+x), y: Math.round(10 * +y), text: text.trim() })
    }
    if (!cells.length || cells.length !== content.match(/BT\n/g)?.length)
      throw Error('Unparsed report text')
    return cells
  })
}

function parse(bytes, month) {
  const records = new Map()
  const sheets = pages(bytes)
  const header = sheets[0].filter(c => c.y < 1000)
  for (const [x, title] of [[130, 'Permit Number'], [187, 'Permit Description'], [323, 'Address'],
    [409, 'Application Date'], [449, 'Issue Date']]) {
    if (header.filter(c => c.x === x).map(c => c.text).join(' ') !== title)
      throw Error('Unrecognized permit columns')
  }
  for (const [i, sheet] of sheets.entries()) {
    const cells = sheet.filter(c => i || c.y >= 1000)
    const numbers = cells.filter(c => c.x === 130)
    if (!numbers.length || numbers.length !== cells.filter(c => c.x === 449).length ||
        numbers.length !== cells.filter(c => numberPattern.test(c.text)).length)
      throw Error('Incomplete permit rows')
    let last = 0
    for (const { text: number, y } of numbers) {
      if (!numberPattern.test(number) || records.has(number) || y <= last) throw Error('Invalid permit number or row order')
      const field = x => {
        const found = cells.filter(c => c.x === x && c.y > last && c.y <= y)
        if (!found.length || found.at(-1).y !== y || (x !== 323 && found.length !== 1))
          throw Error('Unaligned permit fields')
        return found.map(c => c.text)
      }
      const site = field(323)
      const place = site.pop()
      const issued = iso(field(449)[0])
      const applied = iso(field(409)[0])
      if (!issued.startsWith(month + '-') || applied > issued) throw Error('Conflicting dates')
      records.set(number, { number, issued, applied, line: site.join(' '), place, work: field(187)[0] })
      last = y
    }
    if (cells.some(c => [323, 409, 449, 187].includes(c.x) && c.y > last)) throw Error('Orphan permit cells')
  }
  return records
}

function selected(records, id, date) {
  const r = records.get(id)
  if (!r || r.issued !== date) throw invalidSourceRecord;
  const place = /^([A-Z][A-Z '-]*), TX (75\d{3})$/.exec(r.place)
  const match = /^([1-9]\d*[A-Z]?) (?:([NSEW]) )?([A-Z0-9 .'-]+?)(?: (ST|RD|DR|LN|AVE|CIR|CT|CV|PKWY|WAY|BLVD|TRL|COVE))?(?: UNIT: ([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(r.line.toUpperCase().replace(/\s+/g, ' '))
  const missing = /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|TBD|PENDING|NULL|NONE|INVALID|VACANT|UNAVAILABLE|NA|N A|NO ADDRESS|CONFIDENTIAL|REDACTED|UNK)\b|^X+$/
  if (!place || !match || place[1] !== 'SHERMAN' || !/[A-Z]/.test(match[3]) ||
      /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|P\.?O\.? BOX|[NSEW])\b/.test(match[3]) ||
      missing.test(match[3]) || missing.test(match[5] || '') || /^0+$/.test(match[5]))
    throw invalidSourceRecord;
  const [, number, dir, name, suffix, unit] = match
  const address = { country_code: 'US', county_name: 'Grayson', state_code: 'TX', city_name: place[1],
    postal_code: place[2], plus_four_postal_code: null, street_number: number, street_name: name,
    street_pre_directional_text: dir || null, street_post_directional_text: null,
    street_suffix_type: suffix === 'COVE' ? 'Cv' : suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    route_number: /^US HIGHWAY (\d+)$/.exec(name)?.[1] || null, unit_identifier: unit || null }
  const types = { FNCE: 'Fencing', ROOF: 'Roofing', POOL: 'PoolSpaInstallation', DEMO: 'Demolition',
    BLDC: 'CommercialConstruction', BLDM: 'ResidentialConstruction', BLDG: 'ResidentialConstruction',
    SIGN: 'GeneralBuilding', ACCS: 'GeneralBuilding' }
  const code = id.split('-')[2]
  if (!Object.hasOwn(types, code) || !r.work || (['ROOF','SIGN'].includes(code) && code !== r.work) ||
      (code === 'FNCE' && r.work !== 'FENCE') || (code === 'DEMO' && !/DEMOLITION/.test(r.work)) ||
      (code === 'POOL' && !/POOL/.test(r.work))) throw Error('Unsupported work category')
  const improvement = { permit_number: id, permit_issue_date: date, application_received_date: r.applied,
    improvement_type: types[code], improvement_status: 'Permitted', completion_date: null, contractor_type: null,
    improvement_action: /^NEW /.test(r.work) ? 'New' : /REMODEL/.test(r.work) ? 'Alteration' : code === 'DEMO' ? 'Remove' : null }
  return { address, improvement }
}

async function mapPreparedRecord({ input, readCapture, readCaptureBytes, writeJson, writeRelationship }) {
  const [index, report, extra] = input.captures.captures
  const issued = /^issued-(\d{4}-\d\d-\d\d)$/.exec(report?.name)?.[1]
  const id = input.captures.request_identifier
  const matches = (cap, url) => cap.request.method === 'GET' && cap.request.url === url &&
    !Object.keys(cap.request.multiValueQueryString || {}).length
  if (input.captures.sourceUrl !== archive || extra || index?.name !== 'archive' || !validDate(issued) || !numberPattern.test(id) ||
      !matches(index, archive) || !matches(report, reportURL(await readCapture('archive'), issued.slice(0, 7))))
    throw Error('Expected the Sherman archive and linked monthly PDF')
  const records = parse(await readCaptureBytes(report.name), issued.slice(0, 7))
  const { address, improvement } = selected(records, id, issued)
  let n = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++n, type, from, to })
  const source = 'source_http_request'
  for (const [name, cap] of [[source, report], ['source_http_request_archive', index]]) {
    await writeJson(name, cap.request)
    await link('source_http_request_has_source_document', name, input.capture_documents[cap.name])
  }
  for (const [key, data] of [['property_improvement', improvement], ['normalized_address', address],
    ['file', { name: 'Sherman building permit report ' + issued.slice(0, 7), original_url: report.request.url,
      file_format: 'pdf', document_type: 'BuildingPermit' }]]) {
    await writeJson(key, data)
    await link(key + '_has_source_http_request', key, source)
  }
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
