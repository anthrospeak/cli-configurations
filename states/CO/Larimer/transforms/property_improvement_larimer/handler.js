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

function iso(value) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(value);
  const day = m && [m[3], m[1], m[2]].join('-');
  if (!validDate(day)) throw Error('Invalid report date');
  return day;
}
// The Building Division publishes inclusive calendar-month reports.
// Fail if a page, permit, or the printed monthly total is missing.
function reportURL(month) {
  const names = 'jan feb mar apr may jun july aug sept oct nov dec'.split(' ');
  const [year, m] = month.split('-');
  return (
    'https://www.larimer.org/sites/default/files/' +
    names[Number(m) - 1] +
    '-' +
    year +
    '-issued-permits.pdf'
  );
}
function pages(bytes) {
  if (bytes.length > 4000000) throw Error('Unexpected PDF size');
  let pdf = '';
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096));
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF'))
    throw Error('Not a complete report');
  const data = new Map();
  const pattern =
    /(\d+) 0 obj\s*<<\s*\/Length (\d+)\s*\/Filter \[ \/FlateDecode \]\s*>>\s*stream\r?\n/g;
  let m;
  while ((m = pattern.exec(pdf))) {
    const start = pattern.lastIndex;
    pattern.lastIndex += Number(m[2]);
    if (!pdf.startsWith('endstream', pattern.lastIndex) || data.has(m[1]))
      throw Error('Invalid PDF stream');
    data.set(m[1], bytes.subarray(start, pattern.lastIndex));
  }
  const ids = Array.from(pdf.matchAll(/\/Contents \[ (\d+) 0 R \]/g), (x) => x[1]);
  const lines = [];
  for (const [i, id] of ids.entries()) {
    if (!data.has(id)) throw invalidSourceRecord;
    const decoded = inflate(data.get(id));
    let page = '';
    for (let j = 0; j < decoded.length; j += 4096)
      page += String.fromCharCode(...decoded.subarray(j, j + 4096));
    const tokens = Array.from(page.matchAll(/\(((?:\\.|[^\\()])*)\) Tj/g), (x) =>
      x[1].replace(/\\([()\\])/g, '$1').trim(),
    );
    if (
      tokens.length !== page.split(' Tj').length - 1 ||
      page.includes(' TJ') ||
      tokens.pop() !== 'Page ' + (i + 1) + ' of ' + ids.length
    )
      throw Error('Unsupported permit page ' + (i + 1));
    lines.push(...tokens);
  }
  return lines.join('\n');
}
const numberPattern = /^\d\d-[A-Z]+\d{4}$/;
function parse(bytes, month) {
  const raw = pages(bytes);
  const header = raw.match(/^Larimer County Building Permits Issued between (\S+) and (\S+)\n/);
  const last = raw.match(/\nTotal Permits:\s*(\d+)$/);
  if (
    !header ||
    !last ||
    iso(header[1]) !== month + '-01' ||
    !iso(header[2]).startsWith(month) ||
    new Date(Date.parse(iso(header[2])) + 86400000).getUTCDate() !== 1
  )
    throw invalidSourceRecord;
  const parts = raw.slice(0, last.index).split('\nPermit #: ');
  parts.shift();
  if (parts.length !== Number(last[1])) throw Error('Permit count mismatch');
  const rows = new Map();
  for (const block of parts) {
    const number = block.split('\n')[0];
    const dates = Array.from(block.matchAll(/^Issued Date:\s*(\d\d\/\d\d\/\d{4})$/gm));
    if (!numberPattern.test(number) || rows.has(number) || dates.length !== 1)
      throw invalidSourceRecord;
    rows.set(number, { number, issued: iso(dates[0][1]), block });
  }
  return rows;
}
function normalize(street, town, postal) {
  const text = (x) =>
    String(x ?? '')
      .toUpperCase()
      .trim()
      .replace(/\s+/g, ' ');
  const city = text(town),
    zip = text(postal),
    line = text(street);
  const invalid =
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|PENDING|UNNAMED|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|NO LOCATION|UNINCORPORATED|N A|NA|NOT APPLICABLE|NOT PROVIDED|REDACTED|WITHHELD|UNDEFINED|NOT AVAILABLE|NO NAME|PO BOX|P O BOX|UNK)\b/;
  if (
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    invalid.test(city) ||
    invalid.test(line) ||
    !/^8[01]\d{3}(?:-?\d{4})?$/.test(zip)
  )
    throw Error('Missing or invalid Colorado situs');
  const parts = line.match(
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:# *|UNIT |APT |SUITE |STE )([A-Z0-9-]+))?$/,
  );
  if (!parts || (parts[3] && /^(?:0+|-+)$/.test(parts[3]))) throw Error('Invalid house or unit');
  const words = parts[2].split(' ');
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : null;
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null;
  const suffix =
    'Ave St Blvd Dr Ct Ln Way Rd Cir Pl Pkwy Ter Trl Loop Hwy Pt Run Path Aly Sq Xing Vis Cv Pass Rdg Grv Vw Bnd Cres Hts Gln'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[A-Z0-9][A-Z0-9' -]*$/.test(name) ||
    /^0+$/.test(name) ||
    (direction.test(name) && !suffix) ||
    /\b(?:UNIT|APT|STE|SUITE|SPACE|BLDG|LOT|BOX|TRLR)\b/.test(name) ||
    (!suffix && !/^(?:COUNTY ROAD|STATE HIGHWAY|HIGHWAY|US HIGHWAY) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Larimer',
    street_number: parts[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: parts[3] || null,
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length > 5 ? zip.slice(-4) : null,
    route_number: null,
  };
}
function selected(rows, number, issued) {
  const row = rows.get(number);
  if (!row || row.issued !== issued) throw invalidSourceRecord;
  const block = row.block;
  function field(label, next) {
    const pieces = block.split('\n' + label + ':');
    if (pieces.length !== 2 || !pieces[1].includes('\n' + next + ':'))
      throw Error('Missing or conflicting ' + label);
    return pieces[1]
      .split('\n' + next + ':')[0]
      .trim()
      .replace(/\s+/g, ' ');
  }
  const parcel = field('Parcel #', 'Permit Type');
  const category = field('Permit Type', 'Work Class');
  const work = field('Work Class', 'Permit Status');
  const status = field('Permit Status', 'Inspection Area');
  const site = field('Square Feet', 'Valuation').match(
    /^[\d,.]+ (.+), ([A-Za-z '-]+), CO (\d{5}(?:-?\d{4})?)$/,
  );
  const fees = field('Fees Req', 'Fees Col');
  if (!site || !/^\$[\d,]+\.\d\d$/.test(fees) || (parcel && !/^(?!0{10})\d{10}$/.test(parcel)))
    throw invalidSourceRecord;
  const address = normalize(site[1], site[2], site[3]);
  const type =
    {
      Boiler: 'MechanicalHVAC',
      Mechanical: 'MechanicalHVAC',
      Electrical: 'Electrical',
      Plumbing: 'Plumbing',
      'Gas Piping': 'GasInstallation',
      'Re-roof': 'Roofing',
      Addition: 'BuildingAddition',
      Demolition: 'Demolition',
    }[work] ||
    (/^Gas Fireplace/.test(work)
      ? 'GasInstallation'
      : {
          'BLD Residential': 'ResidentialConstruction',
          'BLD Commercial': 'CommercialConstruction',
          'BLD Utility-Detached': 'GeneralBuilding',
          'BLD Miscellaneous': 'GeneralBuilding',
          'BLD Sign': 'GeneralBuilding',
        }[category]);
  if (!/^BLD /.test(category) || !/^BLD /.test(status) || !type)
    throw Error('Unclassified work ' + work);
  const improvement = {
    permit_number: number,
    permit_issue_date: issued,
    improvement_type: type,
    improvement_action: ['New', 'Alteration', 'Addition', 'Replacement', 'Repair'].includes(work)
      ? work
      : work === 'Demolition'
        ? 'Remove'
        : null,
    improvement_status:
      {
        'BLD Issued': 'Permitted',
        'BLD LOC': 'Completed',
        'BLD CO': 'Completed',
        'BLD Stop Action': 'OnHold',
      }[status] || null,
    fee: Number(fees.slice(1).replace(/,/g, '')),
    completion_date: null,
    contractor_type: null,
  };
  const contractor =
    block.split('\nContractors(s):')[1]?.split('\nIns. Holders(s):')[0]?.trim() || '';
  return { address, parcel, improvement, contractor };
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, extra] = input.captures.captures;
  const issued = c?.name.match(/^issued-(\d{4}-\d\d-\d\d)$/)?.[1];
  const number = input.captures.request_identifier;
  if (
    extra ||
    !validDate(issued) ||
    !numberPattern.test(number) ||
    c.request.method !== 'GET' ||
    c.request.url !== reportURL(issued.slice(0, 7)) ||
    Object.keys(c.request.multiValueQueryString || {}).length
  )
    throw Error('Expected one issued permits report');
  const rows = parse(readCaptureBytes(c.name), issued.slice(0, 7));
  const { address, parcel, improvement, contractor } = selected(rows, number, issued);
  let n = 0;
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++n, type, from, to });
  const source = 'source_http_request';
  await writeJson(source, c.request);
  await link('source_http_request_has_source_document', source, input.capture_documents[c.name]);
  async function emit(key, data) {
    await writeJson(key, data);
    await link(key + '_has_source_http_request', key, source);
  }
  const key = 'property_improvement';
  await emit(key, improvement);
  await emit('normalized_address', address);
  await link('property_improvement_has_address', key, 'normalized_address');
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel });
    await link('parcel_has_property_improvement', 'parcel', key);
  }
  if (/\b(?:LLC|INC|CORP|LTD|LLP)\.?$/i.test(contractor) && !/[\n;]/.test(contractor)) {
    await emit('company', { name: contractor, sunbiz_document_number: null });
    await link('property_improvement_has_contractor', key, 'company');
  }
  await emit('file', {
    name: 'Larimer County building permits issued ' + issued.slice(0, 7),
    original_url: c.request.url,
    file_format: 'pdf',
    document_type: 'BuildingPermit',
  });
  await link('property_improvement_has_file', key, 'file');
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
