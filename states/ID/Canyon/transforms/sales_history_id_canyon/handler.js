const modules = { summary: '471', legal: '587', transfers: '588' };
const columns = { legal: 'Description', transfers: 'DocNum|pxfer_date|owner1|Grantee' };
const clean = (x) => (typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : '');
const placeholder =
  /\b(?:N\/?A|NONE|NULL|TBD|TBA|UNKNOWN|UNK|UNASSIGNED|NOT KNOWN|PLACEHOLDER|NO SITE|NO STREET|NO NUMBER|UNDEVELOPED|UNAVAILABLE|UNDETERMINED|VACANT|UNNAMED|MULTIPLE|VARIOUS|TEST|TEMPORARY|REDACTED|PENDING|INVALID|NOT (?:ASSIGNED|AVAILABLE)|NO (?:ADDRESS|SITUS|STREET)|BOX|X{2,})\b/;
const suffix = {
  DR: 'Dr',
  ST: 'St',
  AVE: 'Ave',
  RD: 'Rd',
  WAY: 'Way',
  PL: 'Pl',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  LOOP: 'Loop',
  BLVD: 'Blvd',
  PLZ: 'Plz',
  TER: 'Ter',
  TRL: 'Trl',
  PKWY: 'Pkwy',
  PASS: 'Pass',
  PATH: 'Path',
  DRIVE: 'Dr',
  STREET: 'St',
  ROAD: 'Rd',
  AVENUE: 'Ave',
  COURT: 'Ct',
  LANE: 'Ln',
};
function site(line, city = null, zip = null, plus = null) {
  const x = clean(line);
  const m =
    /^([1-9]\d{0,5}) (.+?)(?: (?:APT|UNIT|SPACE|STE|SUITE|#) *([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(x);
  if (
    !m ||
    placeholder.test(x) ||
    /^9{5,}$/.test(m[1]) ||
    /\b(?:APT|UNIT|SPACE|STE|SUITE|BLDG|LOT|PMB)\b/.test(m[2]) ||
    (m[3] && /^(?:0+|APT|UNIT|SPACE|STE|SUITE)$/.test(m[3]))
  )
    throw invalidSourceRecord;
  const parts = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null;
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null;
  const route = /^(?:US )?HWY ([1-9]\d*)$/.exec(parts.join(' '));
  const type = route ? null : suffix[parts.pop()];
  const name = parts.join(' ');
  if (
    (!route && !type) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    throw Error('Unsupported street');
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    route_number: route?.[1] ?? null,
    unit_identifier: m[3] ?? null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus,
    state_code: 'ID',
    county_name: 'Canyon',
    country_code: 'US',
  };
}
const origin = 'https://id-canyon.publicaccessnow.com';
const pinPattern = /^(?!00000000)\d{8}[ A-Z]\d$/;
function account(pin) {
  if (typeof pin !== 'string' || !pinPattern.test(pin)) throw invalidSourceRecord;
  return 'R' + pin.replace(' ', '0');
}
function request(name, pin) {
  const summary = name === 'summary';
  return {
    url:
      origin +
      '/API/' +
      (summary ? 'AccountSummary/AccountSummary' : 'DataDisplay/DataSources') +
      '/GetData',
    method: 'GET',
    headers: { ModuleId: modules[name], TabId: '39' },
    multiValueQueryString: summary ? { p: [pin] } : { p: [pin], itemsPerPage: ['500'], page: ['1'] },
  };
}
function parse(data, name, pin) {
  if (name === 'summary') {
    const fields = {};
    for (const g of data.summaryData)
      for (const c of g.columnData) {
        const key = c.name.text;
        if (Object.hasOwn(fields, key)) throw Error('Duplicate summary field');
        fields[key] = c.value.text;
      }
    if (fields['Parcel ID'] !== pin) throw invalidSourceRecord;
    site(fields['Property Address']);
    return fields;
  }
  const cols = data.headers.map((h) => h.column);
  const rows = data.groups.flatMap((g) => {
    if (g.groups?.length) throw Error('Unexpected nested data');
    return g.rows.map((r) => {
      const row = {};
      for (const c of r.values) {
        if (!cols.includes(c.column) || Object.hasOwn(row, c.column) || c.isReplacedWithCustomValue)
          throw invalidSourceRecord;
        if (
          c.hyperlink &&
          /[?&]p=/.test(c.hyperlink) &&
          decodeURIComponent(c.hyperlink.split(/[?&]p=/)[1].split('&')[0]) !== pin
        )
          throw invalidSourceRecord;
        row[c.column] = c.value;
      }
      if (Object.keys(row).length !== cols.length) throw invalidSourceRecord;
      return row;
    });
  });
  if (rows.length !== data.totalItems || cols.join('|') !== columns[name])
    throw invalidSourceRecord;
  return rows;
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    pin = captures[0]?.request?.multiValueQueryString?.p?.[0],
    id = account(pin);
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to });
  async function emit(type, key, value, ...sources) {
    await writeJson(key, value);
    for (const name of sources) await link(type + '_has_source_http_request', key, 'req_' + name);
  }
  const data = {};
  async function consume(name, building) {
    const key = building ? name + '-' + building.toLowerCase() : name;
    const capture = captures[Object.keys(data).length];
    const req = capture?.request,
      expected = request(name, pin, building);
    const q = req?.multiValueQueryString,
      want = expected.multiValueQueryString;
    if (
      capture?.name !== key ||
      req.url !== expected.url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(want).length ||
      Object.keys(want).some((k) => JSON.stringify(q[k]) !== JSON.stringify(want[k]))
    )
      throw invalidSourceRecord;
    data[key] = parse(JSON.parse(await readCapture(key)), name, pin);
    await writeJson('req_' + key, req);
    await link('source_http_request_has_source_document', 'req_' + key, input.capture_documents[key]);
  }
  for (const name of Object.keys(modules)) await consume(name);
  if (captures.length !== Object.keys(data).length) throw invalidSourceRecord;
  const s = data.summary;
  const address = site(s['Property Address']);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const use = clean(s['Property Class']);
  if (/\b(?:RES|RESIDENTIAL)\b/.test(use)) property.property_usage_type = 'Residential';
  else if (/\b(?:COMM|COMMERCIAL)\b/.test(use)) property.property_usage_type = 'Commercial';
  const original_url = origin + '/Assessor/PropertySearch/Detail.aspx?p=' + encodeURIComponent(pin);
  await emit('normalized_address', 'address', address, 'summary');
  const raw = data.legal.map((r) => r.Description);
  if (raw.some((v) => typeof v !== 'string' || !v.trim())) throw Error('Invalid legal description');
  const description = raw.join('').trim();
  const parts = /^(\d{2})-(\d+[NS])-(\d+[EW])\b/.exec(description);
  const lot = /\b(?:LOT|LT) ([A-Z0-9-]+)\b/.exec(description);
  const block = /\bBLK ([A-Z0-9-]+)\b/.exec(description);
  const loc = {
    section: parts?.[1] ?? null,
    township: parts?.[2] ?? null,
    range: parts?.[3] ?? null,
    block: block?.[1] ?? null,
    lot: lot && !/\b(?:IN (?:LOT|LT)|LOTS|LTS)\b/.test(description) ? lot[1] : null,
    latitude: null,
    longitude: null,
  };
  property.property_legal_description_text = description || null;
  // The assessor reserves a fixed-width 20-character field after the section and quarter.
  const sub = raw[0]?.slice(13, 33).trim();
  if (
    parts &&
    sub &&
    /^\d{2}-\d[NS]-\d[EW] [NS][EW]  /.test(description) &&
    /\b(?:BLK|LT|LOT)\b/.test(description) &&
    !/^TX\b/.test(sub)
  )
    property.subdivision = sub;
  await emit('location', 'location', loc, 'legal');
  await emit('property', 'property', property, 'summary', 'legal');
  await link('property_has_location', 'property', 'location');
  await link('property_has_address', 'property', 'address');
  if (!data.transfers.length) throw invalidSourceRecord;
  let latest = '',
    primary;
  // Same-day transfers share a date entity. Each source row keeps its own instrument file.
  const docs = new Map();
  for (const [i, r] of data.transfers.entries()) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) 12:00:00 AM$/.exec(r.pxfer_date);
    if (!m) throw Error('Missing transfer date');
    const day = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
    if (day <= '1900-01-01' || day >= '2100-01-01' || new Date(day).toISOString().slice(0, 10) !== day)
      throw invalidSourceRecord;
    const doc = r.DocNum;
    if (
      typeof doc !== 'string' ||
      !/^[A-Z\d-]+$/.test(doc) ||
      /^0+$/.test(doc) ||
      (docs.has(doc) && docs.get(doc) !== day)
    )
      throw Error('Missing or conflicting transfer instrument');
    docs.set(doc, day);
    const sale = 'sale_' + i,
      file = 'file_' + i;
    await emit('sales_history', sale, { ownership_transfer_date: day }, 'transfers');
    const name = 'Canyon ' + id + ' transfer ' + (i + 1) + ' on ' + day + ' instrument ' + doc;
    await emit('file', file, { name, original_url }, 'transfers');
    await link('property_has_file', 'property', file);
    if (day > latest) {
      latest = day;
      primary = i;
    }
  }
  await link('property_has_sales_history', 'property', 'sale_' + primary);
  await link('sales_history_has_file', 'sale_' + primary, 'file_' + primary);
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["additions-r#","commercial","construction","features-r#","floors","improvements","land","rooms-r#","values"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
