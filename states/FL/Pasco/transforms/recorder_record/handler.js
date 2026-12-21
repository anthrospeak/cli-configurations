import * as cheerio from 'cheerio';

export const config = { timeoutMs: 300000 };

async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const capture = input.captures.captures.find((item) => item.name === name);
    const stem = 'source_http_request_' + name.replace(/-/g, '_');
    await writeJson(stem, capture.request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  const fields = recording(cheerio.load(await readCapture('instrument')));
  const number = fields.Instrument;
  const clerk = 'https://app.pascoclerk.com/appdot-public-sup-svcs-results-or-instr-detail-v2.asp';
  checkRequest(input, 'instrument', clerk, { tbqs: number });
  const docs = input.captures.captures.filter((c) => c.name === 'document');
  if (
    input.captures.captures.length !== 2 ||
    docs.length !== 1 ||
    docs[0].type !== 'pdf' ||
    docs[0].request?.method !== 'GET' ||
    !docs[0].request.url.startsWith('https://app.pascoclerk.com/') ||
    !/^\d{10}$/.test(number) ||
    input.captures.request_identifier !== number ||
    fields.Document !== 'MORTGAGE' ||
    !fullDate(fields.Date) ||
    ![fields.Book, fields.Page, fields['# Pages']].every((x) => /^[1-9]\d*$/.test(x))
  ) {
    throw Error('Expected matching Pasco instrument and Clerk mortgage PDF captures');
  }
  const count = Number(fields['# Pages']);
  if (count > 1000) throw Error('Mortgage exceeds OCR page limit');
  const pages = ocr(readCaptureBytes('document'), { engines: true, pages: 4 });
  if (pages.length !== Math.min(4, count)) throw Error('Incomplete Pasco mortgage PDF');
  const terms = documentTerms(pages, fields);
  const request = await source('instrument');
  const document = await source('document');
  const loan = {
    loan_identifier: '12101:' + number,
    recording_date: fullDate(fields.Date),
    lender_name: terms.lender,
    borrower_count: null,
    end_date: terms.due,
    lien_priority_type: null,
    loan_amount: terms.amount,
    loan_closing_date: null,
    loan_purpose_type: null,
    mortgage_type: null,
    note_amount: null,
    note_date: terms.note,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    property_address_as_written: terms.printed,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  };
  await writeJson('deed', {
    deed_type: 'Mortgage',
    instrument_number: number,
    book: fields.Book || undefined,
    page: fields.Page || undefined,
  });
  await writeJson('normalized_address', terms.site);
  await writeJson('loan', loan);
  await link('loan_has_source_http_request', 'loan', document);
  if (terms.lender && /\b(?:BANK|CREDIT UNION|LLC|INC|CORP|CORPORATION|LTD)\b/i.test(terms.lender)) {
    await writeJson('company', { name: terms.lender, sunbiz_document_number: null });
    await link('company_has_loan', 'company', 'loan');
    await link('company_has_source_http_request', 'company', document);
  }
  await link('loan_has_deed', 'loan', 'deed');
  await link('loan_has_address', 'loan', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', document);
  await link('loan_has_source_http_request', 'loan', request);
  await link('deed_has_source_http_request', 'deed', request);
}

function recording($) {
  const fields = {};
  $('#orInstrumentDetails tr').each((_, row) => {
    const cells = $(row).children('td');
    const key = $(row).children('th').text().trim();
    if (key && cells.length === 1) {
      if (Object.hasOwn(fields, key)) throw Error('Duplicate Clerk field');
      fields[key] = cells.text().trim();
    }
  });
  return fields;
}

function fullDate(text) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!match) return null;
  const iso = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0');
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

function termDate(value) {
  const match = /^([a-z]{3,9}) (\d{1,2}),? (\d{4})$/i.exec(value);
  if (!match) return fullDate(value);
  const months =
    'january february march april may june july august september october november december'.split(' ');
  const month = months.findIndex(
    (m) => m === match[1].toLowerCase() || m.slice(0, 3) === match[1].toLowerCase(),
  );
  return month === -1 ? null : fullDate(month + 1 + '/' + match[2] + '/' + match[3]);
}

function documentTerms(pages, fields) {
  const principal = new Set();
  const locations = new Map();
  const noteDates = new Set();
  const dueDates = new Set();
  const lenders = new Set();
  let verified = false;
  let invalid = null;
  for (const engine of ['vision', 'livetext', 'tesseract']) {
    if (!pages[0]?.[engine]) continue;
    const stamp = pages[0][engine].slice(0, 1400).replace(/\s+/g, ' ');
    const ids = [
      ...stamp.matchAll(
        /\b(?:instrument|inst|CFN|clerk.s file)(?:\s*(?:number|no\.?))?\s*[#:\- ]*(\d{10})\b/gi,
      ),
    ];
    if (ids.some((m) => m[1] !== fields.Instrument)) throw invalidSourceRecord;
    if (!ids.length || !/\bPasco County\b/i.test(stamp)) continue;
    const date = fullDate(fields.Date);
    if (![...stamp.matchAll(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g)].some((m) => fullDate(m[0]) === date))
      continue;
    const text = pages.map((p) => p[engine] || '').join('\n');
    const opening = text.slice(0, 10000);
    if (
      /\b(?:assignment of (?:a )?mortgage|mortgage modification|satisfaction of mortgage|reverse mortgage|line of credit|credit line|revolving credit|maximum (?:lien|principal|indebtedness))\b/i.test(
        opening,
      )
    ) {
      throw Error('Not a supported fixed-principal mortgage');
    }
    if (
      !/^\s*(?:(?:FHA|VA|FIRST|SECOND|PURCHASE MONEY|RESIDENTIAL|FLORIDA) +)*MORTGAGE\s*$/im.test(
        opening,
      )
    )
      continue;
    const flat = text
      .replace(/[\[(]\s*(?:Street|City|State|Zip Code)\s*[\])]/gi, ' ')
      .replace(/\s+/g, ' ');
    // Match the signed obligation. Unrelated dollar values such as stamp taxes,
    // fees, insurance limits and future advances are never principal evidence.
    const sums =
      /\b(?:borrower (?:has )?promis(?:es|ed) to pay (?:the )?lender|(?:original )?principal (?:sum|amount) of|note amount\s*:)\s*([^$;]{0,220}?)\$\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?![\d,])/gi;
    for (const m of flat.slice(0, 13000).matchAll(sums)) {
      if (/\b(?:fee|tax|limit|maximum|monthly|insurance|future advance|penalty)\b/i.test(m[1]))
        continue;
      if (
        /[.!?]\s+[A-Z][a-z]|\b(?:agrees? to pay|fees?|costs?|installment|payment|charges?)\b/i.test(
          m[1],
        )
      )
        continue;
      const amount = Number(m[2].replace(/,/g, ''));
      if (amount > 0 && Number.isSafeInteger(Number(m[2].replace(/[,.]/g, '')))) principal.add(amount);
    }
    const sitePattern =
      /\b(?:which (?:currently )?has the address of|property address\s*[:#]|(?:mortgaged )?property (?:is )?commonly known as\s*:?)\s*(\d[^:;]{3,105}?),\s*([a-z][a-z .'-]{1,45}?),?\s+(?:Florida|FL\.?)\s+(3[34]\d{3}(?:-\d{4})?)\b/gi;
    // A reading whose address does not validate (one engine reads "2 SAMPLE WAY [SLREET]") is
    // ignored when another reading validates; its error is thrown only if none does.
    for (const m of flat.matchAll(sitePattern)) {
      let site;
      try {
        site = address(m[1].trim().toUpperCase(), m[2].trim().toUpperCase() + ' FL ' + m[3]);
      } catch (e) {
        invalid = invalid || e;
        continue;
      }
      const printed = m[0].slice(m[0].indexOf(m[1]));
      locations.set(JSON.stringify(site), { site, printed });
    }
    const note =
      /\b(?:promissory )?note,? (?:is )?dated (\d{1,2}\/\d{1,2}\/\d{4}|[a-z]{3,9} \d{1,2},? \d{4})\b/i.exec(
        flat,
      );
    const due =
      /\b(?:in full (?:not )?later than|maturity date (?:is|shall be)|matures on) (\d{1,2}\/\d{1,2}\/\d{4}|[a-z]{3,9} \d{1,2},? \d{4})\b/i.exec(
        flat,
      );
    if (note && termDate(note[1])) noteDates.add(termDate(note[1]));
    if (due && termDate(due[1])) dueDates.add(termDate(due[1]));
    const lender = /["“]Lender["”] is ([A-Z0-9][A-Z0-9 .,'&-]{2,99}?)\. Lender (?:is|has)\b/i.exec(
      flat,
    );
    if (lender) lenders.add(lender[1].trim());
    verified = true;
  }
  if (invalid && !locations.size) throw invalid;
  if (!verified) throw Error('Missing Pasco recording stamp, date or mortgage title');
  if (principal.size !== 1) throw Error('Missing or conflicting original mortgage principal');
  if (locations.size !== 1) throw Error('Missing or conflicting mortgage property address');
  const note = noteDates.size === 1 ? [...noteDates][0] : null;
  const due = dueDates.size === 1 ? [...dueDates][0] : null;
  if ((note && note > fullDate(fields.Date)) || (due && due <= (note || fullDate(fields.Date)))) {
    throw Error('Inconsistent mortgage dates');
  }
  return {
    ...[...locations.values()][0],
    amount: [...principal][0],
    note,
    due,
    lender: lenders.size === 1 ? [...lenders][0] : null,
  };
}

function address(street, locality) {
  const place = /^([A-Z][A-Z .'\-]*?),?\s+FL\s+(\d{5})(?:-(\d{4}))?$/.exec(locality);
  if (
    !street ||
    !place ||
    /^(?:UNKNOWN|TBD|NONE|NA|UNASSIGNED)$/.test(place[1]) ||
    !/^3[34]\d{3}$/.test(place[2])
  )
    throw invalidSourceRecord;
  const unit =
    /(?:,?\s+)(?:(?:APT|UNIT|SUITE|STE|LOT|BLDG)\.?(?:\s+|(?=#))#?\s*|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(
      street,
    );
  if (unit) street = street.slice(0, unit.index);
  if (
    /\b(?:APT|UNIT|SUITE|STE|BLDG|LOT|UNKNOWN|UNASSIGNED|VACANT|TBD|UNDETERMINED)\b|[#;,]|\b(?:NO ADDRESS|NOT ASSIGNED|UNNAMED|NOT AVAILABLE)\b/.test(
      street,
    )
  ) {
    throw Error('Unsupported street or unit');
  }
  const tokens = street.split(' ');
  const number = tokens.shift();
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing unique street number');
  const direction = /^(?:N|E|S|W|NE|SE|NW|SW)$/;
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null;
  const post = tokens.length > 1 && direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null;
  const suffixes = {
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    STREET: 'St',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    LANE: 'Ln',
    COURT: 'Ct',
    WAY: 'Way',
    TERRACE: 'Ter',
    PLACE: 'Pl',
    HIGHWAY: 'Hwy',
    CIRCLE: 'Cir',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    LOOP: 'Loop',
    PATH: 'Path',
  };
  for (const short of Object.values(suffixes)) suffixes[short.toUpperCase()] = short;
  const suffix = suffixes[tokens[tokens.length - 1]];
  if (suffix) tokens.pop();
  const name = tokens.join(' ');
  if (
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '\-]+$/.test(name) ||
    /^(?:NA|NONE|N A|NO STREET)$/.test(name) ||
    (/\b(?:STREET|ROAD|DRIVE|LANE|AVENUE|CIRCLE|COURT|WAY|BOULEVARD|ST|RD|DR|LN|AVE|CIR|CT|BLVD)\s+\d+[A-Z]?$/.test(
      name,
    ) &&
      !/^(?:STATE|COUNTY|US) ROAD \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    city_name: place[1],
    state_code: 'FL',
    county_name: 'Pasco',
    country_code: 'US',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    route_number: null,
    unit_identifier: unit?.[1] || null,
  };
}

function checkRequest(input, name, url, expected) {
  const captures = input.captures.captures.filter((item) => item.name === name);
  const request = captures[0]?.request;
  if (
    captures.length !== 1 ||
    request?.url !== url ||
    request.method !== 'GET' ||
    !Object.entries(expected).every(
      ([key, value]) =>
        typeof value === 'string' &&
        value &&
        request.multiValueQueryString?.[key]?.length === 1 &&
        request.multiValueQueryString[key][0] === value,
    )
  ) {
    throw Error('Mismatched Pasco source: ' + name);
  }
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
