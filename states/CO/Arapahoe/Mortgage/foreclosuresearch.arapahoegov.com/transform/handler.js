import * as cheerio from 'cheerio';
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => clean(v).toUpperCase();
const street = (v) => upper(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');
function address(site, city, zip, state = 'CO', county = 'Arapahoe') {
  const parts = street(site).split(' ');
  const number = parts.shift();
  const unit = parts.at(-1)?.startsWith('#') ? parts.pop().slice(1) : null;
  const dir = /^(?:N|E|S|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1));
  if (suffix) parts.pop();
  const postal = clean(zip).match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !city ||
    !parts.length ||
    parts.some((v) => dir.test(v) || v.includes('#')) ||
    !postal
  )
    throw Error('Ambiguous street address');
  return {
    country_code: 'US',
    state_code: state,
    ...(county ? { county_name: county } : {}),
    city_name: upper(city),
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  };
}
function date(s) {
  const m = clean(s).match(/^(\d\d)[\/-](\d\d)[\/-](\d{4})$/);
  if (!m) throw Error('Invalid date');
  const iso = [m[3], m[1], m[2]].join('-');
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid calendar date');
  return iso;
}
function amount(s) {
  const v = clean(s).replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(v)) throw Error('Unexpected number ' + s);
  return Number(v);
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const requests = new Map();
  let seq = 0;
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  }
  for (const c of captures) {
    if (requests.has(c.name)) throw Error('Duplicate source');
    const key = 'source_http_request_' + requests.size;
    await writeJson(key, c.request);
    requests.set(c.name, key);
  }
  async function entity(type, name, data, ...keys) {
    await writeJson(name, data);
    for (const key of keys) {
      if (!requests.has(key)) throw Error('Missing source ' + key);
      await link(type + '_has_source_http_request', name, requests.get(key));
    }
  }
  const request = (key) => captures.find((c) => c.name === key)?.request;
  const $ = cheerio.load(await readCapture('card'));
  const field = (k) => clean($('#ucParcelHeader_lbl' + k + 'Txt').text());
  const id = field('Ain'),
    pin = field('Pin'),
    site = street(field('SitusAddress')),
    city = upper(field('SitusCity')),
    legal = field('LegalDesc');
  const gis = JSON.parse(await readCapture('gis'));
  const feature = gis.features?.[0],
    row = feature?.attributes;
  if (
    !/^\d{4}-\d{2}-\d-\d{2}-\d{3}$/.test(id) ||
    !/^03\d{7}$/.test(pin) ||
    request('card')?.url !== 'https://parcelsearch.arapahoegov.com/PPINum.aspx' ||
    request('card').multiValueQueryString?.PPINum?.[0] !== id ||
    request('gis')?.url !==
      'https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query' ||
    request('gis').multiValueQueryString?.where?.[0] !==
      "countyFips='005' AND UPPER(situsAdd)='" +
        upper(field('SitusAddress')).replace(/'/g, "''") +
        "'" ||
    [input.parcel?.parcel_identifier, input.parcel_id, input.captures.request_identifier].some(
      (v) => v != null && v !== id,
    ) ||
    gis.error ||
    gis.exceededTransferLimit ||
    gis.features?.length !== 1 ||
    row?.countyFips !== '005' ||
    row.parcel_id !== id ||
    street(row.situsAdd) !== site ||
    upper(row.sitAddCty) !== city
  )
    throw Error('Parcel or situs mismatch');
  const normalized = address(site, city, row.sitAddZip);
  await entity('normalized_address', 'normalized_address', normalized, 'card', 'gis');
  return {
    $,
    field,
    id,
    pin,
    site,
    city,
    legal,
    row,
    feature,
    normalized,
    entity,
    link,
    request,
    readCapture,
    captures,
    requests,
  };
}

function person(first, last, ...middle) {
  const title = (s) =>
    upper(s)
      .toLowerCase()
      .replace(/(^|[-' ])[a-z]/g, (c) => c.toUpperCase());
  if (
    !first ||
    !last ||
    ![first, last, ...middle].every((x) => /^[a-z]+(?:['-][a-z]+)*\.?$/i.test(x))
  )
    return null;
  return {
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
    first_name: title(first),
    last_name: title(last),
    middle_name: middle.length ? middle.map(title).join(' ') : null,
  };
}

// The trustee emits text PDFs with direct-length zlib page streams. Decode
// those streams only, skipping JPEGs, drawing images and embedded fonts.
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if (bytes[0] !== 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Bad zlib header');
  let pos = 16;
  function bits(n) {
    if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page');
    const i = pos >> 3,
      offset = pos & 7;
    pos += n;
    return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1);
  }
  function tree(lengths) {
    const codes = [];
    let code = 0;
    for (let len = 1; len <= 15; len++) {
      const table = [];
      lengths.forEach((v, i) => {
        if (v === len) table[code++] = i;
      });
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
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized trustee page');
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
      literal = tree(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      );
      distance = tree(Array(32).fill(5));
    } else {
      const nl = bits(5) + 257,
        nd = bits(5) + 1,
        nc = bits(4) + 4;
      const sizes = [];
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(
        0,
        nc,
      ))
        sizes[i] = bits(3);
      const symbol = tree(sizes),
        lengths = [];
      while (lengths.length < nl + nd) {
        const k = symbol();
        if (k < 16) lengths.push(k);
        else {
          const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7);
          for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0);
        }
      }
      literal = tree(lengths.slice(0, nl));
      distance = tree(lengths.slice(nl));
    }
    for (;;) {
      const k = literal();
      if (k === 256) break;
      if (k < 256) {
        append(k);
        continue;
      }
      if (k > 285) throw Error('Invalid length');
      const size =
        [
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
          131, 163, 195, 227, 258,
        ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1));
      const d = distance(),
        extra = (d >> 1) - 1;
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra);
      for (let i = 0; i < size; i++) append(out[out.length - back]);
    }
  } while (!final);
  let a = 1,
    b = 0;
  for (const c of out) {
    a = (a + c) % 65521;
    b = (b + a) % 65521;
  }
  if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
    throw Error('Page checksum failed');
  return binary(out);
}

function binary(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 4096)
    s += String.fromCharCode(...bytes.slice(i, i + 4096));
  return s;
}
// The trustee's weekly report has embedded single-byte subset fonts.
// Read its ToUnicode tables and positioned values instead of guessing the
// order of the two "Reception #" fields from plain text or OCR.
function reportPages(bytes) {
  const pdf = binary(bytes);
  function object(id) {
    const start = pdf.search(new RegExp('(?:^|\\n)' + id + ' 0 obj\\s'));
    if (start < 0) throw Error('Missing PDF object');
    return pdf.slice(start, pdf.indexOf('endobj', start));
  }
  function stream(id) {
    const o = object(id);
    const m = o.match(/\/Length\s+(\d+)\s+\/Filter\s*\[\s*\/FlateDecode\s*\]\s*>>\s*stream\r?\n/);
    if (!m) throw Error('Unexpected trustee stream');
    const i = m.index + m[0].length;
    return inflate(Uint8Array.from(o.slice(i, i + Number(m[1])), (c) => c.charCodeAt(0)));
  }
  const fonts = {};
  for (const font of pdf.matchAll(/\/(\w+) (\d+) 0 R\s/g)) {
    if (fonts[font[1]] || !/^\w$/.test(font[1])) continue;
    const map = object(font[2]).match(/\/ToUnicode (\d+) 0 R/);
    if (!map) continue;
    const codes = {};
    for (const r of stream(map[1]).matchAll(/<([\da-f]{2})> <([\da-f]{2})> <([\da-f]{4})>/gi)) {
      const a = parseInt(r[1], 16),
        b = parseInt(r[2], 16);
      for (let i = a; i <= b; i++)
        codes[String.fromCharCode(i)] = String.fromCharCode(parseInt(r[3], 16) + i - a);
    }
    fonts[font[1]] = codes;
  }
  const pages = [];
  for (const ref of pdf.matchAll(/\/Contents\s*\[\s*(\d+) 0 R\s*\]/g)) {
    const data = stream(ref[1]);
    const cells = [];
    let x = 0,
      y = 0,
      font;
    for (const line of data.split(/\r?\n/)) {
      const pos = line.match(/([-\d.]+) ([-\d.]+) (Td|Tm)$/);
      if (pos) {
        x = (pos[3] === 'Td' ? x : 0) + Number(pos[1]);
        y = (pos[3] === 'Td' ? y : 0) + Number(pos[2]);
        continue;
      }
      if (line.endsWith(' Tf')) font = line.split(' ')[0].slice(1);
      if (!/ T[Jj]$/.test(line)) continue;
      let value = '';
      for (const s of line.matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
        for (const c of s[1].replace(/\\([()\\])/g, '$1')) {
          if (!fonts[font]?.[c]) throw Error('Unsupported trustee glyph');
          value += fonts[font][c];
        }
      }
      const prev = cells[cells.length - 1];
      if (prev && prev.x === x && prev.y === y && prev.font === font) prev.value += value;
      else cells.push({ x, y, font, value });
    }
    if (!cells.some((c) => c.value.includes('Election and Demand'))) throw Error('Not an NED page');
    pages.push(cells);
  }
  if (!pages.length || pages.length !== (pdf.match(/\/Type\s*\/Page\b/g) || []).length)
    throw Error('Incomplete NED report');
  return pages;
}

function notices(pages) {
  const rows = [];
  for (const cells of pages) {
    const starts = cells
      .map((c, i) => (c.value === 'Foreclosure Number' ? i : -1))
      .filter((i) => i >= 0);
    if (!starts.length) throw Error('Missing notice heading');
    for (const [i, start] of starts.entries()) {
      const block = cells.slice(start, starts[i + 1]);
      const label = (key) => {
        const c = block.find((c) => c.value.trim().startsWith(key));
        if (!c) throw Error('Missing NED field ' + key);
        return c;
      };
      const rec = label('Recording Date');
      const reception = block.find((c) => c.value === 'Reception #:' && Math.abs(c.y - rec.y) < 1);
      if (!reception || reception.x < 400) throw Error('Unrecognized reception column');
      const valueFont = block.find((c) => Math.abs(c.y - rec.y) < 1 && c.x > 490)?.font;
      if (!valueFont || valueFont === rec.font) throw Error('Missing deed reception');
      const values = block.filter((c) => c.font === valueFont);
      const at = (marker, left, right) =>
        clean(
          values
            .filter((c) => Math.abs(c.y - marker.y) < 1 && c.x >= left && c.x < right)
            .map((c) => c.value)
            .join(''),
        );
      function between(a, b) {
        let text = '',
          last;
        for (const c of values.filter((c) => c.y <= label(a).y + 1 && c.y > label(b).y + 1)) {
          if (last && Math.abs(last.y - c.y) > 2) text += ' ';
          text += c.value;
          last = c;
        }
        return clean(text);
      }
      rows.push({
        instrument: at(rec, 490, 580),
        recorded: at(rec, 290, 410),
        deedDate: at(rec, 100, 200),
        legal: between('Legal:', 'Address'),
        address: at(label('Address'), 60, 580),
        principal: at(label('Original Note Amt'), 110, 210),
        type: at(label('LoanType'), 290, 420),
        rate: at(label('Interest Rate'), 500, 580),
        interest: at(label('Interest Type'), 500, 580),
        holder: between('Current Lender', 'Current Owner'),
        beneficiary: between('Grantee', 'Grantor'),
        borrower: between('Grantor', 'Publication:'),
      });
    }
  }
  return rows;
}

function collateral(n, c) {
  const match = upper(n.address).match(/^(.+?), ([^,]+), CO (\d{5})(?:-(\d{4}))?$/);
  if (
    !match ||
    match[2] !== c.city ||
    match[3] !== c.normalized.postal_code ||
    (match[4] &&
      c.normalized.plus_four_postal_code &&
      match[4] !== c.normalized.plus_four_postal_code)
  )
    return false;
  const words = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    STREET: 'ST',
    AVENUE: 'AVE',
    ROAD: 'RD',
    COURT: 'CT',
    DRIVE: 'DR',
    PLACE: 'PL',
    LANE: 'LN',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
  };
  const full = street(match[1].replace(/\./g, ''))
    .split(' ')
    .map((t) => words[t] || t)
    .join(' ');
  if (full !== c.site) return false;
  // Require the complete platted lot, block, subdivision and filing on both sides.
  function plat(v) {
    const text = upper(v)
      .replace(/[.,]/g, '')
      .replace(/\bHEIGHTS\b/g, 'HTS')
      .replace(/\bSUB(?:DIVISION)?\b/g, '')
      .replace(/\s+/g, ' ');
    const m = text.match(
      /^LOT (\d+) (?:BLK|BLOCK) (\d+) (.+?) (?:(?:FLG|FILING) (?:NO )?(\d+)\b|(\d+)(?:ST|ND|RD|TH) (?:FLG|FILING)\b)/,
    );
    return m && [m[1], m[2], m[3], m[4] || m[5]].join('|');
  }
  return (
    !!plat(n.legal) &&
    plat(n.legal) === plat(c.legal) &&
    !/\b(?:LOTS|TRACT|PARCEL|AND LOT|EXCEPT LOT)\b/i.test(n.legal)
  );
}
export async function handler(args) {
  const c = await context(args);
  const { entity, link, id, captures } = c;
  const sources = captures.filter((c) => c.name.startsWith('notice-'));
  if (
    sources.length !== 1 ||
    !sources[0].request.url.startsWith(
      'https://foreclosuresearch.arapahoegov.com/Foreclosure/Report_Files/',
    )
  )
    throw Error('Expected one trustee report');
  const key = sources[0].name;
  const records = notices(reportPages(await args.readCaptureBytes(key)));
  const selected = records.filter((n) =>
    key === 'notice-parcel' ? collateral(n, c) : key === 'notice-' + n.instrument.toLowerCase(),
  );
  if (selected.length !== 1 || !collateral(selected[0], c))
    throw Error('Missing, ambiguous or unrelated deed of trust');
  const n = selected[0];
  if (
    !/^(?:[A-Z]\d{7}|\d{8})$/.test(n.instrument) ||
    !/^\$[\d,]+\.\d\d$/.test(n.principal) ||
    date(n.deedDate) > date(n.recorded)
  )
    throw Error('Invalid original trust deed data');
  const names = n.borrower
    .replace(/, (?:a |an )?(?:un)?married (?:woman|man)$/i, '')
    .split(/\s+(?:and|&)\s+/i);
  const people = names.map((s) => {
    if (/\b(?:INC|LLC|TRUST|ET AL)\b/i.test(s)) return null;
    const tokens = s.split(' ');
    const first = tokens.shift(),
      last = tokens.pop();
    return person(first, last, ...tokens);
  });
  const lender = n.beneficiary
    .split(/\bas nominee for /i)
    .pop()
    .replace(/,? its successors and assigns\.?$/i, '');
  const nominee = n.beneficiary.match(
    /^(Mortgage Electronic Registration Systems,? Inc\.?).*\bas nominee for /i,
  )?.[1];
  const rate = n.rate.match(/^(\d+(?:\.\d+)?)\s*%$/);
  // The amount is explicitly the original note. The report does not establish
  // funds disbursed, note date, closing date or current lien status.
  const loan = {
    end_date: null,
    lien_priority_type: null,
    loan_amount: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    note_date: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    trustee_name: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
    loan_identifier: '08005:' + n.instrument,
    recording_date: date(n.recorded),
    note_amount: amount(n.principal),
    borrower_count: people.every(Boolean) ? people.length : null,
    lender_name: lender || null,
    note_rate_percent: rate ? Number(rate[1]) : null,
    interest_rate_type: { FIXED: 'Fixed', ADJUSTABLE: 'Adjustable' }[upper(n.interest)] ?? null,
    mortgage_type:
      {
        VA: 'Va',
        FHA: 'Fha',
        CONVENTIONAL: 'Conventional',
        'CONVENTIONAL RESIDENTIAL': 'Conventional',
      }[upper(n.type)] ?? null,
  };
  await entity('loan', 'loan', loan, key);
  await entity(
    'deed',
    'deed',
    { deed_type: 'Deed of Trust', instrument_number: n.instrument },
    key,
  );
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'card', 'gis');
  await link('parcel_has_loan', 'parcel', 'loan');
  await link('loan_has_deed', 'loan', 'deed');
  await link('loan_has_address', 'loan', 'normalized_address');
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    c.requests.get(key),
  );
  for (const [i, p] of people.entries()) {
    if (!p) continue;
    await entity('person', 'person_' + i, p, key);
    await link('person_has_loan', 'person_' + i, 'loan');
  }
  // A beneficiary may append a capacity and trust designation after the legal company name.
  const holder = n.holder.replace(/, as (?:indenture )?trustee for .+$/i, '');
  const companies = [
    ...new Set(
      [lender, nominee, holder].filter(
        (v) => v && /\b(?:LLC|INC|CORPORATION|BANK|AUTHORITY|CREDIT UNION|ASSOCIATION)\b/i.test(v),
      ),
    ),
  ];
  for (const [i, name] of companies.entries()) {
    await entity('company', 'company_' + i, { name, sunbiz_document_number: null }, key);
    await link('company_has_loan', 'company_' + i, 'loan');
  }
}
