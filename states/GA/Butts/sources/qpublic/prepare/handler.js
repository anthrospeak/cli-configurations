// QuickJS has no ZIP or zlib module. Decode only the county's returned-notice
// XLSX members and verify their lengths and CRCs before reading any cells.
function inflate(data, size) {
  const output = new Uint8Array(size);
  let pos = 0,
    offset = 0;
  function bits(n) {
    if (pos + n > data.length * 8) throw Error('Short DEFLATE stream');
    let value = 0;
    for (let i = 0; i < n; i++, pos++) value |= ((data[pos >> 3] >> (pos & 7)) & 1) << i;
    return value;
  }
  function tree(lengths) {
    const tables = Array.from({ length: 16 }, () => []);
    let code = 0;
    for (let n = 1; n <= 15; n++) {
      code *= 2;
      for (let i = 0; i < lengths.length; i++) if (lengths[i] === n) tables[n][code++] = i;
      if (code > 1 << n) throw Error('Invalid Huffman tree');
    }
    return () => {
      let k = 0;
      for (let n = 1; n <= 15; n++) {
        k = 2 * k + bits(1);
        if (tables[n][k] !== undefined) return tables[n][k];
      }
      throw Error('Unknown Huffman code');
    };
  }
  function put(byte) {
    if (offset >= size) throw Error('Oversized worksheet');
    output[offset++] = byte;
  }
  let last;
  do {
    last = bits(1);
    const kind = bits(2);
    if (kind === 3) throw Error('Reserved DEFLATE block');
    if (kind === 0) {
      pos = (pos + 7) & ~7;
      const n = bits(16);
      if (bits(16) !== (n ^ 65535)) throw Error('Corrupt block length');
      for (let i = 0; i < n; i++) put(bits(8));
      continue;
    }
    let lit, dist;
    if (kind === 1) {
      lit = tree(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)));
      dist = tree(Array(32).fill(5));
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4;
      const codes = Array(19).fill(0);
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      for (let i = 0; i < nc; i++) codes[order[i]] = bits(3);
      const next = tree(codes),
        lengths = [];
      while (lengths.length < nl + nd) {
        const x = next();
        if (x < 16) lengths.push(x);
        else {
          if (x === 16 && !lengths.length) throw Error('Missing repeat length');
          const n = x === 16 ? 3 + bits(2) : x === 17 ? 3 + bits(3) : 11 + bits(7);
          lengths.push(...Array(n).fill(x === 16 ? lengths[lengths.length - 1] : 0));
        }
      }
      if (lengths.length !== nl + nd || !lengths[256]) throw Error('Invalid literal table');
      lit = tree(lengths.slice(0, nl));
      dist = tree(lengths.slice(nl));
    }
    for (;;) {
      const l = lit();
      if (l < 256) {
        put(l);
        continue;
      }
      if (l === 256) break;
      const dBits = Math.max(0, ((l - 257) >> 2) - 1);
      const length =
        l === 285 ? 258 : l <= 264 ? l - 254 : 3 + ((4 + ((l - 257) & 3)) << dBits) + bits(dBits);
      const d = dist(),
        extra = (d >> 1) - 1;
      if (d > 29 || l > 285) throw Error('Invalid DEFLATE symbol');
      const distance = d < 4 ? 1 + d : 1 + ((2 + (d & 1)) << extra) + bits(extra);
      if (distance > offset) throw Error('Invalid worksheet back-reference');
      for (let n = 0; n < length; n++) put(output[offset - distance]);
    }
  } while (!last);
  if (offset !== size || Math.ceil(pos / 8) !== data.length) throw Error('Incorrect worksheet length');
  return output;
}

function worksheetFiles(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (i) => view.getUint16(i, true),
    u32 = (i) => view.getUint32(i, true);
  const end = bytes.length - 22,
    files = new Map();
  if (end < 0 || u32(end) !== 0x06054b50 || u16(end + 10) > 80)
    throw Error('Expected returned-notice XLSX report');
  let p = u32(end + 16);
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(p) !== 0x02014b50) throw Error('Bad ZIP entry');
    const len = u16(p + 28),
      name = Buffer.from(bytes.subarray(p + 46, p + 46 + len)).toString();
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name) && name !== 'xl/worksheets/sheet1.xml')
      throw Error('Multiple worksheets');
    if (name === 'xl/worksheets/sheet1.xml') {
      const h = u32(p + 42),
        size = u32(p + 24),
        method = u16(p + 10);
      if (
        files.has(name) ||
        size > 3000000 ||
        u32(h) !== 0x04034b50 ||
        u16(p + 8) & 1 ||
        ![0, 8].includes(method)
      )
        throw Error('Unsupported returned-notice XLSX member');
      const start = h + 30 + u16(h + 26) + u16(h + 28);
      const data = bytes.subarray(start, start + u32(p + 20));
      const raw = method === 8 ? inflate(data, size) : data;
      let crc = -1;
      for (const byte of raw) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      if (raw.length !== size || ~crc >>> 0 !== u32(p + 16)) throw Error('Corrupt workbook XML');
      files.set(name, Buffer.from(raw).toString());
    }
    p += 46 + len + u16(p + 30) + u16(p + 32);
  }
  if (files.size !== 1) throw Error('Missing workbook data');
  return files;
}

const url = 'https://www.qpublic.net/ga/butts/docs/2026%20Returned%20Mail%20List.xlsx';
const validId = (id) => typeof id === 'string' && /^(?!0+$)[A-Z0-9]{8}(?:[A-Z0-9]{3})?$/.test(id);
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();

// This report stores the labels and values in separate inline rich-text runs.
// Read both in order and check the row references before joining the two lines.
function cells(xml, n) {
  const result = {};
  for (const cell of xml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
    const ref = /\br="([A-J])(\d+)"/.exec(cell[1]);
    if (!ref || +ref[2] !== n || ref[1] in result || /<f\b/.test(cell[2]))
      throw Error('Invalid cell reference or formula');
    const text = Array.from(cell[2].matchAll(/<(?:t|v)\b[^>]*>([^<]*)<\/(?:t|v)>/g), (x) => x[1]).join(
      '',
    );
    result[ref[1]] = text
      .replace(
        /&(gt|lt|amp|quot|apos);/g,
        (_, k) => ({ gt: '>', lt: '<', amp: '&', quot: '"', apos: "'" })[k],
      )
      .trim();
  }
  return result;
}
function record(bytes, id) {
  if (!validId(id)) throw Error('Invalid parcel number');
  const xml = worksheetFiles(bytes).get('xl/worksheets/sheet1.xml');
  const lines = Array.from(xml.matchAll(/<row r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g));
  if (
    lines.length !== 805 ||
    lines.some((r, i) => +r[1] !== i + 1) ||
    !/<oddFooter>[^<]*7\/13\/2026 /.test(xml) ||
    cells(lines[0][2], 1).A !== 'ReturnedMail' ||
    cells(lines[804][2], 805).A !== 'Probate Court Signature'
  )
    throw Error('Unexpected Butts 2026 returned-notice report');
  const headers = cells(lines[1][2], 2);
  if (
    !Object.entries({
      A: 'Account No.',
      B: 'TYPE',
      C: 'NAME',
      D: 'MAILADDR',
      F: 'PARCEL NO',
      G: 'Current Value',
      J: 'Previous Value',
    }).every(([k, v]) => headers[k] === v)
  )
    throw Error('Unexpected notice headers');
  let match;
  for (let i = 2; i < 802; i += 2) {
    const r = cells(lines[i][2], i + 1);
    if (!['REAL', 'PERS'].includes(r.B) || (r.B === 'REAL' && !validId(r.F)))
      throw Error('Invalid assessment pair');
    if (r.B !== 'REAL' || r.F !== id) continue;
    const d = cells(lines[i + 1][2], i + 2);
    if (
      match ||
      !/^[1-9]\d*$/.test(r.A) ||
      d.A !== 'Digest Class>' ||
      !d.C?.startsWith('Desc:') ||
      !d.D?.startsWith('Situs:') ||
      !/^Homestead = (YES|NO)$/.test(d.F) ||
      ![r.G, r.J].every((x) => /^[1-9]\d*$/.test(x) && Number.isSafeInteger(+x))
    )
      throw Error('Duplicate or incomplete Butts real parcel');
    const desc = clean(d.C.slice(5));
    const site = street(d.D.slice(6), desc);
    match = {
      parcel: r.F,
      owner: r.C,
      mail: r.D,
      desc,
      site,
      digest: d.B,
      homestead: d.F === 'Homestead = YES',
      current: +r.G,
      previous: +r.J,
    };
  }
  if (!match) throw Error('Parcel missing from Butts 2026 real-property returned notices');
  return match;
}
const invalid =
  /\b(?:MISSING|UNKNOWN|UNK|UNNAMED|UNASSIGNED|UNAVAILABLE|UNDEFINED|UNDETERMINED|UNADDRESSED|NONAME|NO NAME|NO STREET|ADDRESS|NO SITE|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT SET|UNLISTED|NOT APPLICABLE|UNLOCATED|PENDING|VACANT|MULTIPLE|TBD|T B D|TBA|NONE|NULL|NA|N A|X+|TEST|VARIOUS|PARCEL)\b/;
const suffixes = 'Rd St Ct Trl Cir Blvd Dr Ln Ave Way Pkwy Ter Pl Path Cv Loop Trce Pt Sq Walk'.split(
  ' ',
);
const expand = {
  ROAD: 'Rd',
  STREET: 'St',
  COURT: 'Ct',
  TRAIL: 'Trl',
  DRV: 'Dr',
  TR: 'Trl',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
  DRIVE: 'Dr',
  LANE: 'Ln',
  AVENUE: 'Ave',
  PARKWAY: 'Pkwy',
  TERRACE: 'Ter',
  PLACE: 'Pl',
};
const direction = /^(?:N|S|E|W|NE|SE|NW|SW)$/;
function street(line, desc) {
  const parts = clean(line).split(' ');
  let number = parts.shift(),
    unit = null;
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || invalid.test(clean(line).replaceAll('.', '')))
    throw Error('Missing numbered situs or placeholder');
  if (desc !== undefined) {
    const reference =
      /\((\d+)(?:-([A-Z]))?(?:\)|$)/.exec(desc) || /\b(?:DR|RD|ST|AVE|BLVD|LN|TRL|CT) (\d+)$/.exec(desc);
    if (reference) {
      if (reference[1] !== number || (reference[2] && reference[2] !== parts.shift()))
        throw Error('Conflicting description number or suffix');
      // The parenthesized house number disambiguates e.g. 183-C from a unit or directional.
      if (reference[2]) number += reference[2];
    }
    if (/\b(?:APT|UNIT|STE|SUITE|BLDG|TRLR)\b/.test(desc)) throw Error('Ambiguous site unit');
    const labeled = desc
      .replace(/^TRACT \w+ - /, '')
      .split('(')[0]
      .replace(/\b(DR|RD|ST|AVE|BLVD|LN|TRL|CT) \d+$/, '$1')
      .trim();
    if (
      /\b(?:RD|ROAD|ST|STREET|AVE|AVENUE|DR|DRIVE|TRAIL|TRL|CIR|CIRCLE|CT|LN|PKWY|BLVD|WAY|HIGHWAY \d+)$/.test(
        labeled,
      )
    ) {
      const standard = (x) =>
        x
          .split(' ')
          .map((w) => expand[w]?.toUpperCase() || w)
          .join(' ');
      if (standard(labeled) !== standard(parts.join(' ')))
        throw Error('Conflicting situs and description streets');
    }
  } else if (/^(?:STE|SUITE|APT|UNIT|#)$/.test(parts.at(-2))) {
    unit = parts.pop();
    parts.pop();
    if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$/.test(unit)) throw Error('Invalid mail unit');
  }
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts.at(-1)) ? parts.pop() : null;
  const route = /^(?:HIGHWAY|HWY) ([1-9]\d*)$/.exec(parts.join(' '));
  let suffix = null;
  if (!route) {
    const last = parts.pop();
    suffix = expand[last] || suffixes.find((s) => s.toUpperCase() === last);
    if (!suffix) throw Error('Unresolved street suffix');
  }
  const name = parts.join(' ');
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:PO BOX|P O BOX|APT|UNIT|LOT|STE|SUITE|BLDG|TRLR)\b/.test(name) ||
    (!route && parts.some((w) => /^\d+$/.test(w)))
  )
    throw Error('Missing or ambiguous street');
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] || null,
    city_name: null,
    state_code: 'GA',
    postal_code: null,
    plus_four_postal_code: null,
    country_code: 'US',
  };
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (!validId(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Expected only the Butts parcel_id string');
  const response = await tools.http.request({ url });
  if (response.status !== 200) throw Error('Butts returned notices HTTP ' + response.status);
  const result = record(response.body, id);
  await tools.capture.save('notices-' + result.parcel.toLowerCase(), response);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
