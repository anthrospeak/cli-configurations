const places = {
  ALPINE: true,
  'AMERICAN FORK': true,
  BENJAMIN: true,
  'CEDAR FORT': true,
  'CEDAR HILLS': true,
  'CEDAR VALLEY': true,
  DRAPER: true,
  'EAGLE MOUNTAIN': true,
  ELBERTA: true,
  'ELK RIDGE': true,
  FAIRFIELD: true,
  GENOLA: true,
  GOSHEN: true,
  HIGHLAND: true,
  'LAKE SHORE': true,
  LEHI: true,
  LINDON: true,
  MAPLETON: true,
  OREM: true,
  PAYSON: true,
  'PLEASANT GROVE': true,
  PROVO: true,
  SALEM: true,
  SANTAQUIN: true,
  'SARATOGA SPRINGS': true,
  'SPANISH FORK': true,
  'SPRING LAKE': true,
  SPRINGVILLE: true,
  SUNDANCE: true,
  VINEYARD: true,
  'WOODLAND HILLS': true,
};
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WAY: 'Way',
    TERRACE: 'Ter',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'UT') {
  const grid = /^[1-9]\d{0,4}$/.test(name) && /^[NSEW]$/.test(post) && !type;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!/[A-Z]/.test(name) && !grid) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type &&
      !grid &&
      !/^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    !Object.hasOwn(places, clean(a.city))
  )
    throw invalidSourceRecord;
  const line = clean(a.street)
    .replace(/\.(?= |$)/g, '')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)$/, (word) => word[0]);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;

  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Utah',
  };
}

function text(html) {
  return html
    .replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
function one(s, re) {
  const matches = [...s.matchAll(re)];
  if (matches.length !== 1) throw Error('Missing or repeated ' + re.source);
  return matches[0][1];
}
function situs(value) {
  const parts = value.trim().split(/\s+-\s+/);
  if (parts.length !== 2) throw Error('Missing or ambiguous property address');
  return siteOf({ street: parts[0], city: parts[1] });
}
const base = 'https://www.utahcounty.gov/landrecords/';
const serial = (id) =>
  id.slice(0, 2) + ':' + id.slice(2, 5) + ':' + id.slice(5);
const valid = (id) => typeof id === 'string' && /^(?!000000000)\d{9}$/.test(id);
const request = (page, query) => ({
  method: 'GET',
  url: base + page + '.asp',
  multiValueQueryString: Object.fromEntries(
    Object.entries(query).map(([k, v]) => [k, [String(v)]]),
  ),
});
// Utah County Recorder, KOI group 1. Exclude corrections, liens, trust deeds,
// easements and notices. A deed need not represent an arm's-length purchase.
const deeds = new Set(
  'WD|WD W|WD M|WDTRUST|WD FORC|SP WD|SP WD W|SP WD M|SPWD MW|SPWDFOR|SPWDFCW|QCD|QCD W|QCD AS|QCDAS W|QCDRACN|QCDFORC|MAY QCD|DEED|DEED M|DEED W|ADMIN D|ATD|BSALE D|BSALEDW|CONS D|GRNT D|DEBTORD|DEBTD W|EXEC D|EXTRIXD|GIFT D|GRANT D|GRANTDW|GRDN D|D FORC|D FORCW|MARSH D|MAYOR D|PERREPD|PREPQCD|PERREPW|PRO D|SH D|SH D W|TD|TEE D|TEE D M|TEE D W|LFEST D'.split(
    '|',
  ),
);
async function read(id, get) {
  const html = await get('abstract', request('Abstract', { av_serial: id }));
  const s = text(html);
  if (
    one(s, /Abstract Information for Serial # ([\d:]+)/g) !== serial(id) ||
    !s.includes('Additional Information') ||
    !s.includes('Inst Date Rec Date Rec Time') ||
    />Next<\/a>/i.test(html)
  )
    throw invalidSourceRecord;
  const site = situs(one(s, /Property Address: (.*?) Mailing Address:/g));
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const sales = [],
    seen = new Set();
  for (const row of html.split(/<tr\b/i)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(
      (m) => m[1],
    );
    if (!/Document\.asp\?avyear=\d+&aventry=\d+/i.test(row)) continue;
    if (cells.length !== 4) throw Error('Malformed recording');
    const [key, , kind] = cells[1].split(/<br\s*\/?\s*>/i).map(text);
    const ref = /^(\d+)\s*-(\d{4})$/.exec(key);
    if (
      !ref ||
      !kind ||
      !cells[1]
        .toLowerCase()
        .includes('document.asp?avyear=' + ref[2] + '&aventry=' + ref[1] + '"')
    )
      throw invalidSourceRecord;
    if (
      !deeds.has(kind) ||
      /GRANTOR NOT VESTED|VOIDED|NOT A CONVEYANCE/i.test(text(cells[0]))
    )
      continue;
    // Recordation is not proof of the transfer date. Use the dated deed only.
    const [inst, rec] = cells[2].split(/<br\s*\/?\s*>/i).map(text);
    if (!inst) continue;
    const date = (v) => {
      const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(v);
      if (!m) throw Error('Missing date');
      const iso = m[3] + '-' + m[1] + '-' + m[2];
      if (
        iso < '1800-01-01' ||
        ['1899-12-30', '1900-01-01', '1970-01-01'].includes(iso) ||
        new Date(iso).toISOString().slice(0, 10) !== iso
      )
        throw invalidSourceRecord;
      return iso;
    };
    const when = date(inst),
      recorded = date(rec);
    const entry = ref[1] + '-' + ref[2];
    if (when > recorded || recorded.slice(0, 4) !== ref[2] || seen.has(entry))
      throw Error('Conflicting deed');
    seen.add(entry);
    sales.push({ when, entry, kind });
  }
  if (!sales.length) throw noPublishedTransfer;
  return { site, property, sales };
}
async function mapPreparedRecord(ctx) {
  const caps = ctx.input.captures.captures;
  const id = caps[0]?.request?.multiValueQueryString?.['av_serial']?.[0];
  if (!valid(id)) throw invalidSourceRecord;
  const seen = new Set();
  const result = await read(id, async (name, req) => {
    const c = caps.find((x) => x.name === name),
      r = c?.request,
      q = r?.multiValueQueryString;
    const expected = req.multiValueQueryString;
    if (
      !c ||
      seen.has(name) ||
      c.type !== 'html' ||
      c.path !== 'captures/' + name + '.html' ||
      r?.method !== 'GET' ||
      r.url !== req.url ||
      Object.keys(r).length !== 3 ||
      Object.keys(q || {}).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) => q[k]?.length !== 1 || q[k][0] !== expected[k][0],
      )
    )
      throw invalidSourceRecord;
    seen.add(name);
    return ctx.readCapture(name);
  });
  if (seen.size !== caps.length) throw Error('Unexpected additional capture');
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  async function entity(type, value, source, index = '') {
    const name = type + index;
    await ctx.writeJson(name, value);
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_' + source,
    );
    return name;
  }
  for (const c of caps) {
    const name = 'source_http_request_' + c.name;
    const doc = ctx.input.capture_documents?.[c.name];
    if (!doc) throw Error('Embedded evidence missing');
    await ctx.writeJson(name, c.request);
    await link('source_http_request_has_source_document', name, doc);
  }
  const src = 'abstract';
  await entity('property', result.property, src);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', result.site, src),
  );
  await link(
    'property_has_location',
    'property',
    await entity(
      'location',
      {
        latitude: null,
        longitude: null,
        lot: null,
        block: null,
        section: null,
        range: null,
        township: null,
      },
      src,
    ),
  );
  for (const c of caps) {
    const r = c.request;
    const original_url =
      r.url +
      '?' +
      Object.entries(r.multiValueQueryString)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
        .join('&');
    await link(
      'property_has_file',
      'property',
      await entity(
        'file',
        { name: 'Utah County ' + c.name + ' ' + id, original_url },
        c.name,
        '_' + c.name,
      ),
    );
  }
  // The group has one direct sales edge. Retain every qualifying deed with
  // its own document reference, including two deeds executed the same day.
  for (const [i, sale] of result.sales.entries()) {
    const entry = '_' + sale.entry.replace('-', '_');
    const name = await entity(
      'sales_history',
      { ownership_transfer_date: sale.when },
      src,
      entry,
    );
    if (i === 0) await link('property_has_sales_history', 'property', name);
    const [number, year] = sale.entry.split('-');
    const file = await entity(
      'file',
      {
        name: 'Utah County ' + sale.kind + ' ' + sale.entry,
        original_url:
          base + 'Document.asp?avyear=' + year + '&aventry=' + number,
      },
      src,
      entry,
    );
    if (i === 0) await link('sales_history_has_file', name, file);
    else await link('property_has_file', 'property', file);
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
