import { createHash } from 'crypto';
const url = 'https://www.dawsoncountyga.gov/DocumentCenter/View/505/2023-Undeliverable-Notices-PDF';
const validId = (id) =>
  typeof id === 'string' && /^(?!0+$)(?:[A-Z]\d{2}|\d{3}[A-Z]?)(?:\d{3}){1,3}$/.test(id);
// Only use the labeled Situs column, never the preceding owner/mail block.
function street(line) {
  const parts = line.split(' ');
  const number = parts.shift();
  const directions = /^(N|E|S|W|NE|NW|SE|SW)$/;
  const pre = directions.test(parts[0]) && parts.length > 2 ? parts.shift() : null;
  const post = directions.test(parts.at(-1)) ? parts.pop() : null;
  const types = 'Dr Rd St Ct Pl Way Trl Cir Ln Cv Pkwy Blf Rdg Hts Pt Run Walk'.split(' ');
  const word = parts.pop();
  const suffix =
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      COURT: 'Ct',
      PLACE: 'Pl',
      TRAIL: 'Trl',
      CIRCLE: 'Cir',
      LANE: 'Ln',
      COVE: 'Cv',
      BLUFF: 'Blf',
      RIDGE: 'Rdg',
      HEIGHTS: 'Hts',
    }[word] || types.find((x) => x.toUpperCase() === word);
  const name = parts.join(' ');
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z '.-]*$/.test(name) ||
    /\b(UNKNOWN|TBD|NONE|NULL|VACANT|TEST|ADDRESS|MISSING|UNASSIGNED|UNAVAILABLE|UNNAMED|NO NAME|NA|N A|UNK|PENDING|X+|PO BOX|APT|UNIT|LOT|BLDG|STE|SUITE)\b/.test(
      name.replaceAll('.', ''),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: null,
    city_name: null,
    state_code: 'GA',
    postal_code: null,
    plus_four_postal_code: null,
    country_code: 'US',
    route_number: null,
  };
}
function record(pages, id) {
  if (pages.length !== 26) throw Error('Incomplete notice list');
  const records = [];
  for (const engine of Object.keys(pages[0])) {
    if (
      !/DAWSON COUNTY.*ASSESSMENT NOTICES.*AUGUST, 2023/s.test(
        pages[0][engine].replace(/\s+/g, ' '),
      ) ||
      !/PARCEL NO Current Value Previous\s+Value/.test(pages[1][engine])
    )
      throw invalidSourceRecord;
    const hits = [];
    for (let i = 1; i < pages.length; i++) {
      const lines = pages[i][engine].split('\n');
      for (const [j, line] of lines.entries()) {
        const fields =
          /^(\d+) REAL .+? ((?:[A-Z]\d\d|\d{3}[A-Z]?)(?: \d{3}){1,3}) (\S+) (\S+)$/.exec(line);
        if (!fields || fields[2].replaceAll(' ', '') !== id) continue;
        const detail = lines[j + 1]?.startsWith('Digest') ? lines[j + 1] : lines[j + 2];
        const d = /^Digest Class> ([A-Z]) Desc: *(.+?) Situs: *(.+?) Homestead = (YES|NO)$/.exec(
          detail,
        );
        if (
          !d ||
          /\b(?:UNIT|APT|BLDG|SUITE|STE)\b/.test(d[2]) ||
          (!lines[j + 1]?.startsWith('Digest') && /\b(REAL|PERS|Digest|Situs)\b/.test(lines[j + 1]))
        )
          throw invalidSourceRecord;
        hits.push({
          page: i + 1,
          account: fields[1],
          parcel: fields[2],
          digest: d[1],
          desc: d[2],
          site: street(d[3]),
          homestead: d[4] === 'YES',
          amounts: fields.slice(3),
        });
      }
    }
    if (hits.length !== 1) throw Error('Missing or duplicate scanned parcel');
    records.push(hits[0]);
  }
  const [{ amounts, ...r }, ...others] = records;
  for (const { amounts: other, ...row } of others) {
    if (JSON.stringify(row) !== JSON.stringify(r)) throw invalidSourceRecord;
    for (const [i, value] of other.entries()) {
      // Live Text sometimes emits non-numeric glyphs at the right column rule.
      // Require all readable characters to agree with a complete numeric reading.
      if (
        value !== amounts[i] &&
        !(
          /^[0-9,]+[^\x00-\x7f]+$/.test(value) &&
          value.replace(/[^\x00-\x7f]+$/, '') === amounts[i].slice(0, -1)
        )
      )
        throw Error('Conflicting OCR amounts');
    }
  }
  const [current, previous] = amounts.map((s) => {
    if (!/^[1-9]\d{0,2}(,\d{3})+$/.test(s) || !Number.isSafeInteger(Number(s.replaceAll(',', ''))))
      throw Error('Unreadable appraisal');
    return Number(s.replaceAll(',', ''));
  });
  return { ...r, current, previous };
}

async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const [c, ...extra] = input.captures.captures;
  const id = /^notices-([a-z0-9]+)$/.exec(c?.name)?.[1].toUpperCase();
  if (
    !validId(id) ||
    extra.length ||
    c.request.method !== 'GET' ||
    c.request.url !== url ||
    c.request.multiValueQueryString ||
    c.request.body ||
    c.request.json
  )
    throw invalidSourceRecord;
  const bytes = readCaptureBytes(c.name);
  if (
    createHash('sha256').update(bytes).digest('hex') !==
    'fcb7a3952c945691a476a8c533bc57118e2f5246a79aedbb8b80735c1183cc58'
  )
    throw Error('Changed 2023 notice scan');
  const r = record(ocr(bytes, { engines: true }), id);
  const req = 'source_http_request';
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  await writeJson(req, c.request);
  if (input.capture_documents)
    await link('source_http_request_has_source_document', req, input.capture_documents[c.name]);
  async function entity(type, data, suffix = '') {
    const key = type + suffix;
    await writeJson(key, data);
    await link(type + '_has_source_http_request', key, req);
    return key;
  }
  const property = {
    parcel_identifier: r.parcel,
    property_type: 'LandParcel',
    property_legal_description_text: r.desc,
  };
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }[r.digest];
  if (usage) property.property_usage_type = usage;
  const subdivision = /^LOT \d+ ([A-Z ]+ PHASE [IVX]+)$/.exec(r.desc);
  if (subdivision) property.subdivision = subdivision[1];
  await entity('property', property);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', { ...r.site, county_name: 'Dawson' }),
  );
  // Keep multi-lot and partial-lot descriptions intact in the property.
  const lot =
    /^(?:LOT|LT)\s*#?\s*(\d+[A-Z]?)(?= [A-Z]|$)(?! (?:AND|PT)\b)/.exec(r.desc)?.[1] || null;
  await link(
    'property_has_location',
    'property',
    await entity('location', { lot, block: null, range: null, section: null, township: null }),
  );
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Dawson County 2023 returned assessment notices',
      original_url: url,
      file_format: 'pdf',
    }),
  );
  // The annual notice compares current and previous appraisals. Neither is a bill,
  // taxable base, or the fractional assessed value. Only current homestead is shown.
  for (const [tax_year, value] of [
    [2023, r.current],
    [2022, r.previous],
  ]) {
    const key = await entity(
      'tax',
      {
        tax_year,
        property_market_value_amount: value,
        monthly_tax_amount: null,
        property_building_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      '_' + tax_year,
    );
    await link('property_has_tax', 'property', key);
    await taxLinks(key, tax_year);
  }
  async function taxLinks(key, tax_year) {
    await link('tax_has_file', key, 'file');
    if (tax_year === 2023 && r.homestead)
      await link(
        'tax_has_exemptions',
        key,
        await entity('tax_exemption', { tax_year, exemption_type: 'Homestead' }),
      );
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
