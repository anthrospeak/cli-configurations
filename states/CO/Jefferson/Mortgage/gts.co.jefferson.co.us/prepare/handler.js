const assessor = 'https://propertysearch.jeffco.us/api/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(street, cityZip, county = 'Jefferson') {
  const locality = /^([A-Z .'-]+),? ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
    clean(cityZip).toUpperCase(),
  );
  const tokens = clean(street).toUpperCase().replace(/\./g, '').split(' ');
  const number = tokens.shift();
  check(locality && /^\d+[A-Z]?$/.test(number) && +number !== 0, 'Invalid property address');
  const dir = /^(N|NE|E|SE|S|SW|W|NW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const unitAt = tokens.findIndex((t) => /^(?:UNIT|APT|STE|SUITE|#.*)$/.test(t));
  const unit =
    unitAt < 0
      ? null
      : tokens
          .splice(unitAt)
          .join(' ')
          .replace(/^(?:(?:UNIT|APT|STE|SUITE) )?#?\s*/, '');
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'St Dr Ave Pl Blvd Pkwy Rd Cir Sq Ct Way Trl Ln Ter Hwy Loop Run Aly Pt Path Pass Pike Vw Cv Rdg Xing Grv Bnd Hts Gln Park'.split(
      ' ',
    );
  const suffix = tokens.length > 1 && suffixes.find((s) => s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  check(
    tokens.length &&
      (unitAt < 0 || /^[A-Z\d-]+$/.test(unit)) &&
      !tokens.some((t) => dir.test(t)) &&
      !tokens.slice(0, -1).some((t) => suffixes.some((s) => s.toUpperCase() === t)),
    'Ambiguous street or unit',
  );
  return {
    country_code: 'US',
    state_code: locality[2],
    county_name: county,
    city_name: locality[1],
    postal_code: locality[3],
    plus_four_postal_code: locality[4] || null,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
  };
}

// The seed's GIS PIN is called AIN by the assessor. The latter's numeric PIN
// and opaque public property key must agree on all subsequent requests.
async function collect(id, read) {
  check(
    typeof id === 'string' && /^\d{2}-\d{3}-\d{2}-\d{3}$/.test(id),
    'Expected a Jefferson parcel ID string',
  );
  const lookup = await read('index', assessor + 'ain', { ain: [id] });
  const row = lookup.items?.[0];
  check(
    lookup.totalCount === 1 &&
      lookup.items.length === 1 &&
      row.ain === id &&
      /^\d+$/.test(row.pin) &&
      /^[\w-]+$/.test(row.uniquePropertyId),
    'Ambiguous or missing assessor match',
  );
  const { pin, uniquePropertyId: key } = row;
  async function api(name, path, root = assessor) {
    const data = await read(name, root + path);
    check(data.success === true && data.responseStatus === 200, 'Invalid response for ' + name);
    return data;
  }
  function verify(p) {
    check(
      p?.ain === id &&
        p.pin === pin &&
        p.uniquePropertyId === key &&
        clean(p.propertyAddress) === clean(row.propertyAddress) &&
        clean(p.propertyCityStateZip) === clean(row.city) + ', CO ' + row.postalCode,
      'Parcel or situs conflict',
    );
    return p;
  }
  const card = verify((await api('card', 'property/' + key)).propertyDetails);
  const address = site(card.propertyAddress, card.propertyCityStateZip);
  async function list(name, type = name, param = key) {
    const rows = (await api(name, type + '/' + param))[type + 'DetailsList'];
    check(Array.isArray(rows) && rows.every((x) => x.pin === pin), 'Detail PIN mismatch for ' + name);
    return rows;
  }
  const legal = await list('legal', 'legalDescription');
  check(legal.length > 0, 'No legal description');
  const result = { id, card, address, legal };
  return result;
}
// The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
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
    if (out.length >= 2000000 || c === undefined) throw Error('Invalid or oversized report page');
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
      for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(0, nc))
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
          3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
          163, 195, 227, 258,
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
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096));
  return s;
}
// Linearized Trustee reports split the first page between several streams.
// Reassemble before reading Tj/TJ operators. A large negative kern separates
// the recording date from the reception number on the same baseline.
function reportRows(bytes) {
  const pdf = binary(bytes);
  check(pdf.startsWith('%PDF-') && bytes.length < 5000000, 'Expected trustee report PDF');
  let content = '';
  for (const m of pdf.matchAll(
    /<<\s*\/Filter\s*\/FlateDecode\s*\/Length\s+(\d+)\s*>>\s*stream\r?\n/g,
  )) {
    const start = m.index + m[0].length;
    content += inflate(bytes.slice(start, start + Number(m[1]))) + '\n';
    check(content.length < 6000000, 'Oversized report');
  }
  const lines = [];
  for (const op of content.matchAll(/\[(.*?)\]\s*TJ|\(((?:\\.|[^()\\])*)\)\s*Tj/gs)) {
    let value = op[2] || '';
    if (op[1])
      for (const part of op[1].matchAll(/\(((?:\\.|[^()\\])*)\)|(-?[\d.]+)/g))
        value += part[1] ?? (Number(part[2]) < -500 ? ' ' : '');
    lines.push(
      clean(
        value
          .replace(/\\([()\\])/g, '$1')
          .replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8))),
      ),
    );
  }
  const pages = lines.filter((x) => /^Page \d+ of \d+$/.test(x));
  check(
    pages.length &&
      pages.every((p, i) => p === 'Page ' + (i + 1) + ' of ' + pages.length) &&
      lines[0].startsWith('Notices of Election and Demand Filed in Jefferson County'),
    'Incomplete or unknown trustee report',
  );
  return lines
    .join('\n')
    .split('Foreclosure Number:\n')
    .slice(1)
    .map((section) => {
      const field = (a, b) => clean(section.split(a + '\n')[1]?.split('\n' + b)[0]);
      const dates = field('Legal:', 'Address:');
      // NED date, scheduled sale, deed date, NED reception, deed recording and reception.
      const header =
        /^(\d{2}\/\d{2}\/\d{4}) (\d{2}\/\d{2}\/\d{4}) (\d{2}\/\d{2}\/\d{4}) (\d+) (\d{2}\/\d{2}\/\d{4}) (\d{10}) (.+)$/.exec(
          dates,
        );
      const terms = field('Original Note Amt:', 'Current Lender (Beneficiary):');
      const amounts =
        /^(.+?,\s*[A-Za-z .'-]+, CO \d{5}(?:-\d{4})?) (\$[\d,]+\.\d\d) \$[\d,]+\.\d\d (.+?) \d{2}\/\d{2}\/\d{4} (\d+(?:\.\d+)?) (Fixed|Adjustable|Variable)$/i.exec(
          terms,
        );
      return {
        header,
        amounts,
        dates,
        terms,
        grantee: field('Grantee (Lender On Deed of Trust):', 'Grantor (Borrower On Deed of Trust)'),
        grantor: field('Grantor (Borrower On Deed of Trust)', 'Publication:'),
        beneficiary: field('Current Lender (Beneficiary):', 'Current Owner:'),
      };
    });
}
const reportBase = 'https://gts.co.jefferson.co.us/Report_Files/NED%20';
function iso(date) {
  const [m, d, y] = date.split('/');
  const result = [y, m, d].join('-');
  check(new Date(result).toISOString().slice(0, 10) === result, 'Invalid trustee date');
  return result;
}
function normalize(s) {
  const words = {
    STREET: 'ST',
    DRIVE: 'DR',
    AVENUE: 'AVE',
    ROAD: 'RD',
    COURT: 'CT',
    LANE: 'LN',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    NORTH: 'N',
    SOUTH: 'S',
    WEST: 'W',
    EAST: 'E',
    PARKWAY: 'PKWY',
  };
  return clean(s)
    .toUpperCase()
    .replace(/[.,]/g, '')
    .replace(/\b[A-Z]+\b/g, (w) => words[w] || w)
    .replace(/-\d{4}$/, '');
}
function select(bytes, data, instrument, url) {
  const { card, legal, address } = data;
  check(legal.length === 1 && !address.unit_identifier, 'Need a single platted situs without a unit');
  const situs = normalize(card.propertyAddress + ' ' + card.propertyCityStateZip);
  const rows = reportRows(bytes).filter((r) =>
    instrument ? r.header?.[6] === instrument : normalize(r.terms).startsWith(situs + ' '),
  );
  check(
    rows.length === 1 && rows[0].amounts && rows[0].header,
    'No unique, complete deed of trust in report',
  );
  const row = rows[0],
    h = row.header;
  check(
    normalize(row.amounts[1]) === situs && !/\b(?:UNIT|APT|SUITE)\b/i.test(h[7]),
    'Collateral address mismatch',
  );
  const day = iso(h[1]).split('-');
  check(
    url === reportBase + [+day[1], +day[2], day[0]].join('-') + '.pdf' &&
      iso(h[3]) <= iso(h[5]) &&
      iso(h[5]) <= iso(h[1]) &&
      h[4] !== h[6],
    'Deed and report conflict',
  );
  const desc = h[7].toUpperCase(),
    r = legal[0];
  const lot = desc.match(/\bLOT\s+(\w+)/g) || [];
  const block = desc.match(/\bBLOCK\s+(\w+)/)?.[1];
  const key = (v) => clean(v).replace(/^0+/, '');
  const plat = (s) =>
    clean(
      s
        .toUpperCase()
        .replace(/^\d+\s+/, '')
        .replace(/\b(?:SUBDIVISION|NO\.)/g, '')
        .replace(/\bFILING\b/g, 'FLG')
        .replace(/[.,#]/g, ''),
    );
  const subdivision = plat(card.subdivision);
  check(
    lot.length &&
      lot.every((l) => key(l.split(/\s+/)[1]) === key(r.lot)) &&
      key(block) === key(r.block) &&
      subdivision &&
      (' ' + plat(desc) + ' ').includes(' ' + subdivision + ' '),
    'Trustee legal description mismatch',
  );
  const explicit = desc.match(/PARCEL ID NUMBER:\s*([\d-]+)/)?.[1];
  check(!explicit || explicit === card.pin || explicit === card.ain, 'Trustee parcel mismatch');
  return row;
}
// Some TLS clients lack the cipher suite served by this legacy host. A
// trusted local transport may fetch the same public path over verified TLS.
// Require explicit configuration and the upstream URL in Content-Location.
async function trustee(tools, params, url) {
  if (params?.trusteeRelayPort == null) return tools.http.get(url);
  const port = params.trusteeRelayPort;
  check(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Invalid trustee relay port');
  const path = url.slice('https://gts.co.jefferson.co.us'.length);
  const reply = await tools.http.get('http://127.0.0.1:' + port + path);
  check(
    reply.status === 200 && reply.headers['content-location'] === url,
    'Trustee relay response mismatch',
  );
  return { ...reply, url, request: { method: 'GET', url } };
}
export async function fetch({ input, tools, params }) {
  const ids = [
    input.parcel_id,
    input.parcel?.parcel_identifier,
    input.source_identifier,
    input.request_identifier,
  ].filter((v) => v != null);
  const id = ids[0];
  check(
    ids.every((v) => v === id) && (!input.county || /^Jefferson( County)?$/i.test(input.county)),
    'Conflicting parcel input',
  );
  const result = await collect(id, async (name, url, query) => {
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: query || {},
    });
    check(response.status === 200, name + ' HTTP ' + response.status);
    const data = response.json();
    await tools.capture.save(name, response);
    return data;
  });
  const instrument = input.instrument_number;
  check(
    instrument == null || (typeof instrument === 'string' && /^\d{10}$/.test(instrument)),
    'Invalid reception number',
  );
  let file;
  if (input.report_date) {
    check(/^\d{4}-\d{2}-\d{2}$/.test(input.report_date), 'Expected ISO report_date');
    const [y, m, d] = input.report_date.split('-');
    file = [+m, +d, y].join('-') + '.pdf';
  } else {
    const index = await trustee(tools, params, 'https://gts.co.jefferson.co.us/report?t=7');
    file = index.text().match(/href="Report_Files\/NED (\d{1,2}-\d{1,2}-\d{4}\.pdf)"/)?.[1];
    check(index.status === 200 && file, 'Missing latest NED report');
  }
  const url = reportBase + file;
  const pdf = await trustee(tools, params, url);
  check(pdf.status === 200, 'Trustee PDF HTTP ' + pdf.status);
  const row = select(pdf.body, result, instrument, url);
  await tools.capture.save('report-' + row.header[6], pdf);
}
