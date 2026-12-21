import { createHash } from 'crypto';
// Public issued permits by work class, June 1 report. Dates inclusive.
const url =
  'https://www.dawsoncountyga.gov/DocumentCenter/View/2024/2026-Building-Permit-Issued-YTD-May';
const first = '2026-01-01',
  last = '2026-05-31';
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
  const [, m, d, y] = /^(\d\d?)\/(\d\d)\/(\d{4})$/.exec(raw) || [];
  const day = y + '-' + m?.padStart(2, '0') + '-' + d;
  if (!validDate(day)) throw Error('Invalid report date');
  return day;
}
function cells(bytes) {
  let pdf = '';
  for (let i = 0; i < bytes.length; i += 4096)
    pdf += String.fromCharCode(...bytes.subarray(i, i + 4096));
  const refs = [...pdf.matchAll(/\/Contents (\d+) 0 R/g)];
  if (
    !pdf.startsWith('%PDF-') ||
    !pdf.trimEnd().endsWith('%%EOF') ||
    bytes.length !== 280696 ||
    refs.length !== 75 ||
    new Set(refs.map((m) => m[1])).size !== 75
  )
    throw Error('Unexpected Dawson permit PDF');
  const streams = new Map();
  const pattern = /\b(\d+) 0 obj\s*<<\/Filter\[\/FlateDecode\]\/Length (\d+)>>stream\r?\n/g;
  let m;
  while ((m = pattern.exec(pdf))) {
    const start = pattern.lastIndex;
    pattern.lastIndex += Number(m[2]);
    if (
      streams.has(m[1]) ||
      !/^\s*endstream/.test(pdf.slice(pattern.lastIndex, pattern.lastIndex + 20))
    )
      throw Error('Invalid permit report stream');
    streams.set(m[1], bytes.subarray(start, pattern.lastIndex));
  }
  const result = [];
  for (const [i, [, ref]] of refs.entries()) {
    if (!streams.has(ref)) throw Error('Missing report page');
    const text = Buffer.from(inflate(streams.get(ref))).toString();
    let x, y;
    const page = [];
    for (const line of text.split('\n')) {
      const matrix = /^1 0 0 1 ([-.\d]+) ([-.\d]+) Tm$/.exec(line);
      const move = /^([-.\d]+) ([-.\d]+) Td$/.exec(line);
      if (matrix) {
        x = +matrix[1];
        y = +matrix[2];
      } else if (move) {
        x += +move[1];
        y += +move[2];
      } else if (/ T[jJ]$/.test(line)) {
        const t = /^\((.*)\) Tj$/.exec(line);
        if (!t || !Number.isFinite(x + y)) throw Error('Unreadable permit cell');
        const value = t[1]
          .replace(/\\([()\\])/g, '$1')
          .trim()
          .replace(/\s+/g, ' ');
        if (value) page.push({ x: Math.round(x), y: -y, value });
      }
    }
    const footer = page.findIndex((c) => c.value === 'Page ' + (i + 1) + ' of 75');
    const header = page.findIndex((c) => c.value === 'Assigned To');
    if (
      page[0]?.value !== 'PERMITS ISSUED BY WORK CLASS (01/01/2026 TO 05/31/2026)' ||
      header < 1 ||
      footer <= header ||
      page[footer + 1]?.value !== 'June 01, 2026' ||
      !page.slice(0, header).some((c) => c.x === 198 && c.value === 'Issue Date') ||
      !page.slice(0, header).some((c) => c.x === 354 && c.value === 'Main Address') ||
      (i === 0 && !page.some((c) => c.value === 'FOR DAWSON COUNTY, GA'))
    )
      throw invalidSourceRecord;
    result.push(...page.slice(header + 1, footer));
  }
  return result;
}
const dayPattern = /^\d\d\/\d\d\/\d{4}$/;
// The report draws the permit number last in each header row, sometimes
// split across two lines. Date and fee bands may continue over a page break.
function report(bytes) {
  const data = cells(bytes);
  const total = data.findIndex((c) => c.value === 'GRAND TOTAL OF PERMITS:');
  const keys = [];
  for (let i = 0; i < data.length; i++) {
    const cell = data[i];
    if (cell.x !== 18 || !cell.value.includes('-')) continue;
    let start = i - 1;
    while (start >= 0 && !(data[start].x === 108 && Math.abs(data[start].y - cell.y) < 4)) start--;
    if (start < 0 || i - start > 20) throw Error('Missing permit header');
    keys.push({ i, start });
  }
  if (total < 0 || data[total + 1]?.value !== '514' || keys.length !== 514)
    throw Error('Incomplete permit report');
  const seen = new Set();
  return keys.map(({ i, start }, n) => {
    const head = data.slice(start, i);
    const tail = data.slice(i, keys[n + 1]?.start ?? total);
    const col = (x) =>
      head
        .filter((c) => c.x === x)
        .map((c) => c.value)
        .join(' ');
    const date = (x) => tail.filter((c) => c.x === x && dayPattern.test(c.value));
    const fees = tail.filter((c) => c.x === 354 && c.value.startsWith('$'));
    const marked = tail
      .filter((c) => c.x === 18)
      .map((c) => c.value)
      .join('');
    const number = marked.replace(/[*]$/, '');
    const applied = date(108),
      issued = date(198),
      closed = date(438);
    if (
      !/^[A-Z]+-\d\d-\d{4}-\d+$/.test(number) ||
      seen.has(number) ||
      applied.length !== 1 ||
      issued.length !== 1 ||
      closed.length > 1 ||
      fees.length !== 1 ||
      !/^\$\d{1,3}(?:,\d{3})*\.\d{2}$/.test(fees[0].value) ||
      !['Dawson County', 'City of Dawsonville'].includes(col(606))
    )
      throw invalidSourceRecord;
    seen.add(number);
    const issue = iso(issued[0].value);
    if (issue < first || issue > last) throw Error('Out-of-range permit');
    return {
      number,
      hold: marked !== number,
      issue,
      applied: iso(applied[0].value),
      closed: closed.length ? iso(closed[0].value) : null,
      type: col(108),
      work: col(198),
      address: col(354),
      district: col(606),
      status: col(286),
      parcel: col(690),
      // Zone is in the same horizontal band as the fee. The report
      // repeats the code as both the zone ID and the display label.
      zone:
        tail
          .find((c) => c.x === 108 && Math.abs(c.y - fees[0].y) < 0.6)
          ?.value.replace(/^([A-Z0-9-]+) \1$/, '$1') || null,
      description: tail.find((c) => c.x === 155)?.value || '',
      fee: Number(fees[0].value.replace(/[$,]/g, '')),
    };
  });
}
const suffixes =
  'Ave Blf Blvd Cir Ct Cv Dr Ext Hts Ln Pass Pkwy Pl Pt Rd Rdg St Trce Trl Vw Way'.split(' ');
const full = {
  AVENUE: 'Ave',
  BLUFF: 'Blf',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  COVE: 'Cv',
  DRIVE: 'Dr',
  EXTENSION: 'Ext',
  HEIGHTS: 'Hts',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  POINT: 'Pt',
  ROAD: 'Rd',
  RIDGE: 'Rdg',
  STREET: 'St',
  TRACE: 'Trce',
  TRAIL: 'Trl',
  VIEW: 'Vw',
};
const direction = (v) =>
  ({
    NORTH: 'N',
    EAST: 'E',
    SOUTH: 'S',
    WEST: 'W',
    NORTHEAST: 'NE',
    NORTHWEST: 'NW',
    SOUTHEAST: 'SE',
    SOUTHWEST: 'SW',
  })[v] || (/^(N|E|S|W|NE|NW|SE|SW)$/.test(v) ? v : null);
function site(value) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'-]+), (?:(?:(?:SUITE|UNIT|STE|APT) )?([A-Z0-9-]+), )?(DAWSONVILLE|JASPER|MARBLE HILL), GA(?: (\d{5}))?$/.exec(
      value.toUpperCase(),
    );
  if (!m) throw Error('Missing or ambiguous main address');
  const [, number, street, unit, city, zip] = m;
  if (
    (zip && zip !== { DAWSONVILLE: '30534', JASPER: '30143', 'MARBLE HILL': '30148' }[city]) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$/.test(unit))) ||
    /\b(UNK|N A|NA|UNKNOWN|TBD|NONE|TBA|TEST|ADDRESS|VACANT|UNNAMED|UNASSIGNED|UNAVAILABLE|PENDING|MISSING|NO NAME|VARIOUS|X+|NULL|LOT|UNIT|STE|SUITE|APT|PO BOX|BLDG)\b/.test(
      (street + ' ' + (unit || '')).replaceAll('.', ''),
    )
  )
    throw invalidSourceRecord;
  const parts = street.split(' ');
  const post = direction(parts.at(-1));
  if (post) parts.pop();
  const pre = parts.length > 2 ? direction(parts[0]) : null;
  if (pre) parts.shift();
  const route = /^(?:GA|HIGHWAY|HWY|US) ([1-9]\d*)$/.exec(parts.join(' '));
  const unsuffixed = /^(GLADE|BROW|OVERLOOK)$/.test(parts.at(-1));
  const end = route || unsuffixed ? '' : parts.pop();
  const suffix = full[end] || suffixes.find((v) => v.toUpperCase() === end);
  const name = parts.join(' ');
  if (
    !route &&
    ((!suffix && !unsuffixed) ||
      !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
      !/[A-Z]/.test(name) ||
      /\b(N|S|E|W|NE|SE|NW|SW)\b/.test(name) ||
      /\b(ROAD RD|DRIVE DR|LANE LN|STREET ST|COURT CT)\b/.test(street))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: route?.[1] || null,
    unit_identifier: unit || null,
    city_name: city,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Dawson',
    postal_code: zip || null,
    plus_four_postal_code: null,
  };
}
function validate(r) {
  if (
    !['Issued', 'Complete'].includes(r.status) ||
    /Short Term Rentals/.test(r.type) ||
    /^Fire (Operational|Plan Review)$/.test(r.work) ||
    /^(?:CO |Certificate of Occupancy)/i.test(r.description)
  )
    throw Error('Not a confirmed work permit');
  if (r.applied > r.issue || (r.closed && r.closed < r.issue)) throw Error('Conflicting dates');
  if (
    r.parcel &&
    (/^0+$/.test(r.parcel.replaceAll(' ', '')) ||
      !/^(?:[A-Z]\d{2}|\d{3}[A-Z]?)(?: \d{3}){1,3}$/.test(r.parcel))
  )
    throw invalidSourceRecord;
  return site(r.address);
}
function classification(r) {
  let type = {
    Building: r.type.includes('Residential') ? 'ResidentialConstruction' : 'CommercialConstruction',
    Pool: 'PoolSpaInstallation',
    Electrical: 'Electrical',
    Mechanical: 'MechanicalHVAC',
    Plumbing: 'Plumbing',
    Land: 'SiteDevelopment',
    Driveway: 'DrivewayPermit',
    Fire: 'FireProtectionSystem',
    Sign: 'GeneralBuilding',
  }[r.type.split(' ')[0]];
  if (/^Demolition/.test(r.work)) type = 'Demolition';
  if (/^Addition/.test(r.work)) type = 'BuildingAddition';
  if (r.work === 'Fence') type = 'Fencing';
  if (r.work === 'Manufactured Home') type = 'MobileHomeRV';
  if (!type) throw Error('Unknown work category');
  const action =
    type === 'Demolition'
      ? 'Remove'
      : /^New /.test(r.work)
        ? 'New'
        : /^Addition /.test(r.work)
          ? 'Addition'
          : r.work === 'HVAC Changeout' || /^Replac(?:e|ement)\b/i.test(r.description)
            ? 'Replacement'
            : /^Repair\b/i.test(r.description)
              ? 'Repair'
              : /^Remodel\b/i.test(r.description)
                ? 'Alteration'
                : /^(?:Install(?:ation of)? (?:a )?(?:new |a whole home)|Install and wire a new)\b/i.test(
                      r.description,
                    )
                  ? 'New'
                  : null;
  return { improvement_type: type, improvement_action: action };
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, ...rest] = input.captures.captures;
  const req = c?.request;
  if (
    rest.length ||
    req?.url !== url ||
    req.method !== 'GET' ||
    req.body ||
    req.json ||
    req.multiValueQueryString
  )
    throw Error('Unexpected Dawson permit request');
  const bytes = readCaptureBytes(c.name);
  if (
    createHash('sha256').update(bytes).digest('hex') !==
    'f414299efdbb954ee5838cf2bb297db377b40d164834b460622a61b0107e5f08'
  )
    throw Error('Unexpected permit report revision');
  const rows = report(bytes);
  const r = rows.find((r) => c.name === 'permit-' + r.number.toLowerCase() + '-' + r.issue);
  if (!r) throw Error('Missing or conflicting permit number and issue date');
  const address = validate(r);
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const source = 'source_http_request',
    improvement = 'property_improvement';
  const doc = input.capture_documents?.[c.name];
  if (!doc) throw Error('Missing embedded permit report');
  await writeJson(source, req);
  await link('source_http_request_has_source_document', source, doc);
  async function emit(type, data) {
    await writeJson(type, data);
    await link(type + '_has_source_http_request', type, source);
  }
  await emit(improvement, {
    permit_number: r.number,
    application_received_date: r.applied,
    permit_issue_date: r.issue,
    permit_close_date: r.closed,
    improvement_status: r.hold ? 'OnHold' : r.status === 'Complete' ? 'Completed' : 'Permitted',
    fee: r.fee,
    ...classification(r),
    contractor_type: null,
    completion_date: null,
  });
  await emit('normalized_address', address);
  await link('property_improvement_has_address', improvement, 'normalized_address');
  if (r.parcel) {
    await emit('parcel', { parcel_identifier: r.parcel });
    await link('parcel_has_property_improvement', 'parcel', improvement);
    await emit('property', {
      parcel_identifier: r.parcel,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      zoning: r.zone,
    });
    await link('property_has_property_improvement', 'property', improvement);
  }
  await emit('file', {
    name: 'Dawson County issued permits through May 2026 – ' + r.number,
    original_url: url,
    file_format: 'pdf',
    document_type: 'BuildingPermit',
  });
  await link('property_improvement_has_file', improvement, 'file');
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
