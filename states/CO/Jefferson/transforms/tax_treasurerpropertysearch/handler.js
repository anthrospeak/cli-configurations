const service = 'https://treasurerpropertysearch.jeffco.us/api/';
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
  const missing =
    /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|PENDING|NO NAME|NO NUMBER|UNNAMED|TBD|UNDETERMINED|VACANT|UNINCORPORATED|UNADDRESSED|NOT AVAILABLE|NO (?:SITUS|ADDRESS|STREET)|N\/?A)\b/;
  check(
    !/^0+[A-Z]?$/.test(number) &&
      !missing.test(tokens.join(' ')) &&
      !missing.test(locality[1]) &&
      !/^(00000|99999)$/.test(locality[3]) &&
      (!county || locality[2] === 'CO'),
    'Missing or placeholder situs',
  );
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
      tokens.every((t) => /^[A-Z0-9'-]+$/.test(t)) &&
      /[A-Z]/.test(tokens.join(' ')) &&
      (unitAt < 0 || (/^[A-Z\d-]+$/.test(unit) && !missing.test(unit))) &&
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

// The seed's GIS PIN is called AIN by the treasurer. The latter's numeric PIN
// and opaque public property key must agree on all subsequent requests.
async function collect(id, read) {
  check(
    typeof id === 'string' && /^\d{2}-\d{3}-\d{2}-\d{3}$/.test(id),
    'Expected a Jefferson parcel ID string',
  );
  const lookup = await read('index', service + 'ain', { ain: [id] });
  const row = lookup.items?.[0];
  check(
    lookup.success === true &&
      lookup.responseStatus === 200 &&
      lookup.uri === 'api/ain?ain=' + id &&
      lookup.totalCount === 1 &&
      lookup.filteredCount === 1 &&
      lookup.items.length === 1 &&
      row?.ain === id &&
      typeof row.pin === 'string' &&
      typeof row.uniquePropertyId === 'string' &&
      /^\d+$/.test(row.pin) &&
      /^[\w-]+$/.test(row.uniquePropertyId),
    'Ambiguous or missing parcel match',
  );
  const { pin, uniquePropertyId: key } = row;
  function verifyKeys(obj) {
    if (!obj || typeof obj !== 'object') return;
    check(
      (obj.uniquePropertyId == null || obj.uniquePropertyId === key) &&
        (obj.pin == null || obj.pin === pin) &&
        (obj.ain == null || obj.ain === id),
      'Conflicting parcel identifier',
    );
    for (const child of Object.values(obj)) verifyKeys(child);
  }
  async function api(name, path) {
    const data = await read(name, service + path);
    verifyKeys(data);
    check(data.success === true && data.responseStatus === 200, 'Invalid response for ' + name);
    return data;
  }
  function verify(p) {
    check(
      p?.ain === id &&
        p.pin === pin &&
        p.uniquePropertyId === key &&
        typeof p.propertyAddress === 'string' &&
        typeof row.city === 'string' &&
        clean(row.city) &&
        typeof row.postalCode === 'string' &&
        /^\d{5}(-\d{4})?$/.test(row.postalCode) &&
        (p.city == null || clean(p.city) === clean(row.city)) &&
        (p.postalCode == null || p.postalCode === row.postalCode) &&
        p.addressNumber === parseInt(clean(p.propertyAddress), 10) &&
        clean(p.propertyAddress) === clean(row.propertyAddress) &&
        clean(p.propertyCityStateZip) === clean(row.city) + ', CO ' + row.postalCode,
      'Parcel or situs conflict',
    );
    return p;
  }
  const account = await api('card', 'property/' + key);
  const card = verify(account.propertyDetails);
  const address = site(card.propertyAddress, card.propertyCityStateZip);
  function verifyHistory(h) {
    check(
      h?.ain === id &&
        h.pin === pin &&
        h.uniquePropertyId === key &&
        clean(h.propertyAddress) === clean(card.propertyAddress) &&
        clean(h.propertyCityStateZip).replace(/-\d{4}$/, '') ===
          clean(card.propertyCityStateZip).replace(/-\d{4}$/, ''),
      'History property conflict',
    );
  }
  const current = card.taxYear;
  check(Number.isInteger(current) && current >= 1900, 'No billed year');
  const charges = (await api('charges', 'taxChargeAndPayment/' + key)).taxChargeAndPaymentDetails;
  check(
    Number.isFinite(charges?.fullOriginalBill) &&
      charges.fullOriginalBill >= 0 &&
      charges.tagShortDescription === row.tagShortDescription,
    'Invalid tax bill or district',
  );
  const allocation = (await api('allocation', 'taxAllocation/' + key)).taxAllocationDetailsList;
  check(Array.isArray(allocation), 'Missing tax allocation');
  if (allocation.length && !card.exemptionExists && !charges.fullAbatement) {
    const total = allocation.reduce((sum, x) => sum + x.grossTax, 0);
    check(
      Math.abs(total - charges.fullOriginalBill - charges.fullSidBilled) < 0.02,
      'Tax allocation disagrees with bill',
    );
  }
  const bills = [];
  const statements = new Set();
  async function addBill(year, amount, payments, source) {
    check(Number.isFinite(amount) && amount >= 0, 'Missing original tax');
    const statement = payments.taxChargeSummaryByYearId;
    check(
      payments.showTaxStatementLink === true &&
        Number.isSafeInteger(statement) &&
        statement > 0 &&
        !statements.has(statement),
      'Missing or duplicate statement',
    );
    statements.add(statement);
    const name = 'statement' + year;
    const pdf = await read(
      name,
      service + 'taxStatement/getTaxStatementPdf/' + statement,
      undefined,
      true,
    );
    bills.push({ year, amount, name, pdf, source });
  }
  const payments = await api('payments', 'taxPayment/' + key);
  await addBill(current, charges.fullOriginalBill, payments, 'payments');
  if (account.showHistory !== false) {
    const history = (await api('years', 'propertyHistory/' + key + '/0')).propertyHistoryDetails;
    verifyHistory(history);
    const seen = new Set();
    for (const { value: y, name } of history.taxYears) {
      check(
        Number.isInteger(y) && y >= 1900 && y < current && !seen.has(y) && name === String(y),
        'Invalid historical billing year',
      );
      seen.add(y);
      const source = 'bill' + y;
      const item = await api(source, 'taxPaymentHistory/' + key + '/' + y);
      await addBill(y, item.baseTax, item, source);
    }
  }
  return { card, address, bills, charges };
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
    if (out.length >= 2000000 || c === undefined)
      throw Error('Invalid or oversized statement page');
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
// Jefferson's text statements place the summary in the first compressed page stream.
// The back page contains general instructions. Keep both pages in the capture.
function statement({ year, amount, pdf }, card, charges) {
  check(pdf.length < 3000000, 'Oversized statement');
  const raw = binary(pdf);
  const stream = /<<\s*\/Length (\d+)\s+\/Filter \[ \/FlateDecode \]\s*>>\s*stream\r?\n/.exec(raw);
  check(raw.startsWith('%PDF-') && /%%EOF\s*$/.test(raw) && stream, 'Invalid statement PDF');
  const start = stream.index + stream[0].length;
  const body = inflate(pdf.slice(start, start + Number(stream[1])));
  const fields = Array.from(body.matchAll(/\(((?:\\.|[^()\\])*)\)\s*Tj/g), (m) =>
    clean(m[1].replace(/\\([()\\])/g, '$1')),
  );
  const after = (label, offset = 1) => {
    const pos = fields.indexOf(label);
    check(pos >= 0 && pos + offset < fields.length, 'Missing statement field ' + label);
    return fields[pos + offset];
  };
  check(
    fields.includes('REAL PROPERTY') &&
      fields.includes('TAX STATEMENT') &&
      after('PIN:') === card.pin &&
      after('AIN:') === card.ain &&
      after('Property Address:') === clean(card.propertyAddress) &&
      after('Tax Year / Payable') === String(year + 1) &&
      after('Tax Year / Payable', 2) === String(year),
    'Statement property or year mismatch',
  );
  const current = year === card.taxYear;
  if (current) check(after('TAG:') === charges.tagShortDescription, 'Statement district mismatch');
  const numeric = (s) => Number(s.replace(/,/g, ''));
  // The printing order is the reverse of each column. Before the valuation
  // total are the fund charges and their subtotal, excluding separate SID bills.
  const subtotal = fields.indexOf('Sub Total');
  const total = fields.indexOf('Total', subtotal + 1);
  const messages = fields.indexOf('Messages');
  check(subtotal >= 0 && total > subtotal && messages > total, 'Unsupported tax statement table');
  const rates = fields
    .slice(total, messages)
    .filter((x) => /^\d+\.\d{4}$/.test(x))
    .map(numeric);
  const values = fields
    .slice(subtotal, total)
    .filter((x) => /^[\d,]+\.\d{2}$/.test(x))
    .map(numeric);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  check(
    rates.length > 1 &&
      values.length >= rates.length &&
      Math.abs(sum(rates.slice(1)) - rates[0]) < 0.0001 &&
      (!current || rates[0] === Number(charges.totalMillLevy)),
    'Conflicting statement levy',
  );
  const gross = values.at(-rates.length);
  check(Math.abs(sum(values.slice(1 - rates.length)) - gross) < 0.01, 'Conflicting fund subtotal');
  let exemption;
  if (fields.includes('Exemptions/Credits')) {
    const credit =
      /property tax exemption has been applied[^$]*reduction in tax of \$([\d,]+\.\d{2})/i.exec(
        fields.join(' '),
      );
    check(credit && after('Messages', 2) === '-' + credit[1], 'Unverified exemption');
    exemption = numeric(credit[1]);
  }
  check(Math.abs(gross - (exemption || 0) - amount) < 0.005, 'Conflicting general tax amount');
  const assessed = after('Valuation', 2) === 'Assessed';
  const valuation = fields.slice(total + 1, total + (assessed ? 3 : 2));
  check(
    after('Valuation') === 'Actual' && valuation.every((x) => /^\d{1,3}(,\d{3})*$/.test(x)),
    'Unknown valuation format',
  );
  const tax = {
    tax_year: year,
    yearly_tax_amount: amount,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount: null,
    property_market_value_amount: numeric(valuation.at(-1)),
    millage_rate: rates[0],
  };
  if (assessed) tax.property_assessed_value_amount = numeric(valuation[0]);
  return { tax, exemption, fields };
}

function legalDescription(fields) {
  const start = fields.findIndex((s) => s.startsWith('Section '));
  check(start >= 0, 'Missing statement location');
  const text = fields.slice(start, start + 2).join(' ');
  const parts =
    /^Section (\d+) Township (\d+) Range (\d+) Qtr \w+ SubdivisionCd \d+ SubdivisionName (.+?) Block (?:([\w-]+) )?Lot ([\w-]+) Size: /.exec(
      text,
    );
  check(parts, 'Unsupported legal description');
  const [, section, township, range, subdivision, block, lot] = parts;
  return { text, subdivision, location: { section, township, range, block: block || null, lot } };
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
  const capture = (name) => captures.find((c) => c.name === name);
  const id = capture('index')?.request.multiValueQueryString?.ain?.[0];
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Requested parcel conflicts with capture',
  );
  const used = new Set();
  const data = await collect(id, async (name, url, query, pdf) => {
    const req = capture(name)?.request;
    check(
      !used.has(name) &&
        req?.url === url &&
        req.method === 'GET' &&
        JSON.stringify(req.multiValueQueryString || {}) === JSON.stringify(query || {}),
      'Unexpected source for ' + name,
    );
    used.add(name);
    return pdf ? await readCaptureBytes(name) : JSON.parse(await readCapture(name));
  });
  check(used.size === captures.length, 'Unexpected extra capture');
  const { address, card, bills, charges } = data;
  const statements = bills.map((b) => statement(b, card, charges));
  const legal = legalDescription(statements[0].fields);
  const primary = bills[0].name;
  let serial = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  const source = (k) => 'source_http_request_' + k.replace(/-/g, '_').toLowerCase();
  for (const { name, request } of input.captures.captures) {
    await writeJson(source(name), request);
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    );
  }
  async function emit(type, name, value, ...sources) {
    await writeJson(name, value);
    for (const k of new Set(sources))
      await link(type + '_has_source_http_request', name, source(k));
    return name;
  }
  await emit('normalized_address', 'normalized_address', address, 'index', 'card');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal.text,
    subdivision: legal.subdivision,
  };
  if (/\bResidential\b/i.test(card.propertyClassDescription))
    property.property_usage_type = 'Residential';
  await emit('property', 'property', property, 'index', 'card', primary);
  await link('property_has_address', 'property', 'normalized_address');
  await emit('location', 'location', legal.location, primary);
  await link('property_has_location', 'property', 'location');
  await emit(
    'tax_authority',
    'tax_authority',
    {
      authority_name: 'Jefferson County Treasurer',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    primary,
    'card',
    'allocation',
  );
  await link('property_has_tax_authority', 'property', 'tax_authority');
  // Both authority and exemption relationships are singletons in this group.
  let linkedExemption = false;
  for (const [i, { tax, exemption }] of statements.entries()) {
    const { year, name, source } = bills[i];
    const sources = [name, source, ...(i === 0 ? ['charges', 'allocation', 'card'] : ['years'])];
    const row = await emit('tax', 'tax_' + year, tax, ...sources);
    await link('property_has_tax', 'property', row);
    const file = await emit(
      'file',
      'file_' + year,
      {
        name: 'Jefferson County real property tax statement ' + year,
        original_url: capture(name).request.url,
      },
      name,
    );
    await link('property_has_file', 'property', file);
    await link('tax_has_file', row, file);
    if (!i) await link('tax_has_authority', row, 'tax_authority');
    if (exemption != null) {
      const key = await emit(
        'tax_exemption',
        'tax_exemption_' + year,
        { tax_year: year, exemption_type: null, exemption_value: exemption },
        name,
      );
      if (!linkedExemption) await link('tax_has_exemptions', row, key);
      linkedExemption = true;
    }
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
