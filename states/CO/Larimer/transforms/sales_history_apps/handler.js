const base = 'https://apps.larimer.org/api/assessor2/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const parcelId = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id);
function query(name, id, account) {
  if (name === 'property')
    return {
      method: 'GET',
      url: base + 'property/',
      multiValueQueryString: { prop: ['property'], parcel: [id] },
    };
  const year = name.match(/^levies(\d{4})$/)?.[1];
  return {
    method: 'GET',
    url: base + (year || name === 'propinfo' ? 'treasurer/' : ''),
    multiValueQueryString: {
      prop: [year ? 'taxdist' : name],
      accountno: [account],
      ...(year ? { yr: [year] } : {}),
    },
  };
}
function records(data) {
  if (!Array.isArray(data?.columns) || data.error || data.truncated)
    throw Error('Invalid assessor response');
  if (data.records === null && !data.columns.length) return [];
  if (
    !Array.isArray(data.records) ||
    data.records.length >= 500 ||
    data.records.some((r) => data.columns.some((k) => !Object.hasOwn(r, k)))
  )
    throw Error('Incomplete assessor rows');
  return data.records;
}
function identify(rows, id) {
  const r = rows[0];
  if (
    rows.length !== 1 ||
    !parcelId(id) ||
    r.parcelnb !== id ||
    !/^R\d{7}$/.test(r.accountno) ||
    r.accountno !== 'R' + r.schedulenum ||
    r.protected ||
    !clean(r.locationaddress)
  )
    throw invalidSourceRecord;
  return r;
}
function verify(rows, r) {
  const a = rows[0];
  if (
    rows.length !== 1 ||
    a.parcelnb !== r.parcelnb ||
    a.accountno !== r.accountno ||
    a.schedulenum !== r.schedulenum ||
    a.status !== 'A' ||
    a.field1 ||
    !['', '0'].includes(clean(a.mhspace)) ||
    clean(a.locationaddress) !== clean(r.locationaddress) ||
    clean(a.locationcity) !== clean(r.locationcity) ||
    a.locationzipcode !== r.zipcode ||
    a.taxarea !== r.taxarea ||
    clean(a.ownername1) !== clean(r.ownername1)
  )
    throw invalidSourceRecord;
  return a;
}
function receiptQuery(number) {
  if (typeof number !== 'string' || !/^\d{5,13}$/.test(number))
    throw Error('Invalid reception number');
  return {
    method: 'GET',
    url: base + 'treasurer/',
    multiValueQueryString: { prop: ['doc'], receipts: [number] },
  };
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
function amount(x) {
  if (typeof x !== 'string' || !/^\d*\.?\d+$/.test(x) || !Number.isFinite(Number(x)))
    throw Error('Invalid numeric evidence');
  return Number(x);
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures;
  const id = caps.find((c) => c.name === 'property')?.request?.multiValueQueryString?.parcel?.[0];
  if (
    !parcelId(id) ||
    [input.parcel_id, input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const requests = {};
  let n = 0;
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++n, type, from, to });
  async function save(type, name, body, ...sources) {
    await writeJson(name, body);
    for (const s of sources) await link(type + '_has_source_http_request', name, requests[s]);
  }
  let account;
  async function read(name) {
    if (requests[name]) throw Error('Repeated source ' + name);
    const c = caps.find((c) => c.name === name),
      req = c?.request;
    const expected = name.startsWith('receipt')
      ? receiptQuery(name.slice(7))
      : query(name, id, account);
    const q = req?.multiValueQueryString;
    if (
      req?.method !== 'GET' ||
      req.url !== expected.url.replace(/\/$/, '') ||
      !q ||
      Object.keys(q).length !== Object.keys(expected.multiValueQueryString).length ||
      Object.entries(expected.multiValueQueryString).some(
        ([key, [v]]) => !Array.isArray(q[key]) || q[key].length !== 1 || q[key][0] !== v,
      )
    )
      throw Error('Invalid ' + name + ' request');
    if (!input.capture_documents[name]) throw Error('Missing embedded source');
    const source = 'source_http_request_' + name;
    requests[name] = source;
    await writeJson(source, req);
    await link('source_http_request_has_source_document', source, input.capture_documents[name]);
    return records(JSON.parse(await readCapture(name)));
  }
  const r = identify(await read('property'), id);
  account = r.accountno;
  if ((await read('field1')).length) throw Error('Withheld account');
  const a = verify(await read('detail'), r);
  const sites = await read('multiple');
  if (
    sites.length !== 1 ||
    sites.some(
      (s) =>
        clean(s.locationaddress) !== clean(a.locationaddress) ||
        clean(s.mhspace) !== clean(a.mhspace),
    )
  )
    throw Error('Ambiguous situs');
  const address = normalize(a.locationaddress, a.locationcity, a.locationzipcode);
  const legal = a.legalsearch?.trim() || null;
  const grid = clean(a.subdivisiondescr).match(/^S(\d+) T(\d+) R(\d+)$/);
  const location = {
    block: clean(legal).match(/\bBL(?:OC)?K ([\w-]+)\b/)?.[1] || null,
    lot: clean(legal).match(/^LOT ([\w-]+)(?:,|$| EX )/)?.[1] || null,
    section: grid?.[1] || null,
    township: grid?.[2] || null,
    range: grid?.[3] || null,
  };
  if (a.lat || a.lng) {
    const latitude = Number(a.lat),
      longitude = Number(a.lng);
    if (!(latitude > 39 && latitude < 42 && longitude > -107 && longitude < -104))
      throw invalidSourceRecord;
    Object.assign(location, { latitude, longitude });
  }
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type:
      {
        'SINGLE FAMILY RESIDENTIAL': 'SingleFamily',
        DUPLEX: 'Duplex',
        TOWNHOUSE: 'Townhouse',
        CONDOMINIUM: 'Condominium',
      }[clean(r.occdescr)] || 'LandParcel',
  };
  if (['Residential', 'Commercial', 'Agricultural', 'Industrial'].includes(a.accttype))
    property.property_usage_type = a.accttype;
  if (!grid && a.subdivisiondescr) property.subdivision = a.subdivisiondescr.trim();
  async function core(...sources) {
    await save('property', 'property', property, 'property', 'detail', ...sources);
    await save(
      'normalized_address',
      'normalized_address',
      address,
      'property',
      'detail',
      'multiple',
    );
    await link('property_has_address', 'property', 'normalized_address');
    await save('location', 'location', location, 'detail');
    await link('property_has_location', 'property', 'location');
  }
  function complete() {
    if (caps.length !== Object.keys(requests).length) throw Error('Unexpected captures');
  }
  await core();
  const transfers = await read('sales');
  const url = base + '?prop=sales&accountno=' + account;
  await save(
    'file',
    'file',
    { name: 'Larimer County assessor sales history', original_url: url },
    'sales',
  );
  await link('property_has_file', 'property', 'file');
  const seen = new Set();
  transfers.sort((x, y) => y.saledt.localeCompare(x.saledt));
  for (const [i, t] of transfers.entries()) {
    const { saledt: day, recptno: number } = t;
    if (
      !/^\d{4}-\d\d-\d\d$/.test(day) ||
      day <= '1900-01-01' ||
      new Date(day).toISOString().slice(0, 10) !== day ||
      (number && seen.has(number))
    )
      throw invalidSourceRecord;
    seen.add(number);
    const receipt = 'receipt' + number;
    const parties = number ? await read(receipt) : [];
    if (parties.some((p) => p.XXCFN !== number || p.ID !== parties[0].ID))
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: day };
    const price = t.salep == null ? null : amount(t.salep);
    const multi =
      t.multi_parcel === true ||
      t.multi_parcel === 'Y' ||
      parties.some((p) =>
        /\b(?:MULTIPLE|PARCELS|LOTS|TRACTS|ETAL|ET AL)\b|\bLOT:\s*\d+\s*(?:[,&-]|AND |THRU |TO )|\bLOT:.*\bLOT:/i.test(
          p.DOCLEGAL || '',
        ),
      );
    if (!multi && price > 0) sale.purchase_price_amount = price;
    const key = 'sales_history_' + i;
    await save('sales_history', key, sale, 'sales', ...(parties.length ? [receipt] : []));
    // This group allows only one property and file link. All transfers retain source links.
    if (!i) {
      await link('property_has_sales_history', 'property', key);
      await link('sales_history_has_file', key, 'file');
    }
  }
  if (!transfers.length) throw noPublishedTransfer;
  complete();
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["impdtl","improvement","landatt","valuedetail"])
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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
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
