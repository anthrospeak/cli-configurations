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
function money(value) {
  if (!/^\$[\d,]+(?:\.\d\d)?$/.test(value))
    throw Error('Invalid dollar value ' + value);
  return Number(value.slice(1).replaceAll(',', ''));
}
function rows(html, id, kind) {
  const entries = [];
  for (const row of html.split(/<tr\b/i)) {
    const m =
      /<a href="(PropertyValues|TaxDetail)\.asp\?av_serial=([\d:]+)&av_year=(\d+)">(\d+)<\/a>/i.exec(
        row,
      );
    if (!m) continue;
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map((c) => text(c[1]))
      .filter(Boolean);
    if (
      m[1] !== kind ||
      m[2].replaceAll(':', '') !== id ||
      m[3] !== m[4] ||
      cells[0] !== m[3] ||
      !/^\d{4}$/.test(m[3]) ||
      cells.length !== (kind === 'TaxDetail' ? 8 : 12)
    )
      throw invalidSourceRecord;
    entries.push(cells);
  }
  if (!entries.length || !html.includes('Main Menu'))
    throw Error('Incomplete annual records');
  return entries;
}
async function read(id, get) {
  const v = await get(
    'values',
    request('PropertyValuesHistory', { av_serial: id }),
  );
  if (
    one(text(v), /Property Values History For: (\d+)/g) !== id ||
    !text(v).includes('Homesite Market Value') ||
    />Next<\/a>/.test(v)
  )
    throw invalidSourceRecord;
  const years = new Map();
  for (const row of rows(v, id, 'PropertyValues')) {
    const year = Number(row[0]);
    if (years.has(year) || year < 1800)
      throw invalidSourceRecord;
    const [res, agr, com, land, ir, ia, ic, building, , , market] = row
      .slice(1)
      .map(money);
    if (land !== res + agr + com || building !== ir + ia + ic)
      throw Error('Conflicting subtotals');
    years.set(year, {
      fields: {
        tax_year: year,
        property_market_value_amount: market,
        property_land_amount: land,
        property_building_amount: building,
      },
      sources: ['values'],
    });
  }
  const latest = Math.max(...years.keys());
  const notice = await get(
    'notice',
    request('ValNotice', { av_serial: id, av_tax_year: latest }),
  );
  const s = text(notice);
  if (
    one(s, /Serial Number: ([\d:]+)/g) !== serial(id) ||
    Number(one(s, /Tax Year: (\d+)/g)) !== latest
  )
    throw invalidSourceRecord;
  const site = situs(one(s, /Property Address: (.*?) Tax Area:/g));
  const total = one(s, /Total Property Market Value \$[\d,]+ (\$[\d,]+)/g);
  if (money(total) !== years.get(latest).fields.property_market_value_amount)
    throw invalidSourceRecord;
  years.get(latest).sources.push('notice');
  // Follow only the published next link for this same tax account.
  let offset = 0,
    prior = Infinity;
  for (;;) {
    const name = 'bills' + offset;
    const html = await get(
      name,
      request('TaxSummary', { av_serial: id, ...(offset ? { offset } : {}) }),
    );
    if (
      one(text(html), /Serial Number: ([\d:]+)/g) !== serial(id) ||
      !text(html).includes(
        'General Tax Penalties Fees Adjustments Payments Balance',
      )
    )
      throw invalidSourceRecord;
    const bills = rows(html, id, 'TaxDetail');
    for (const row of bills) {
      const year = Number(row[0]),
        tax = money(row[2]);
      if (year >= prior || year < 1800)
        throw invalidSourceRecord;
      prior = year;
      if (row[1] === '0' && row.slice(2).every((x) => x === '$0.00')) continue;
      const item = years.get(year) ?? {
        fields: { tax_year: year, property_building_amount: null },
        sources: [],
      };
      item.fields.yearly_tax_amount = tax;
      item.sources.push(name);
      years.set(year, item);
    }
    if (!/>Next<\/a>/i.test(html)) break;
    const next = one(
      html,
      /TaxSummary\.asp\?av_serial=(\d+&offset=\d+)">Next<\/a>/gi,
    );
    offset += bills.length;
    if (next !== id + '&offset=' + offset || offset > 200)
      throw invalidSourceRecord;
  }
  return {
    site,
    property: {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    },
    years,
    latest,
  };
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
  const src = 'notice';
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
  const authority = await entity(
    'tax_authority',
    {
      authority_name: 'Utah County',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    src,
  );
  await link('property_has_tax_authority', 'property', authority);
  for (const [year, { fields, sources }] of result.years) {
    const name = await entity(
      'tax',
      {
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        ...fields,
      },
      sources[0],
      '_' + year,
    );
    await link('property_has_tax', 'property', name);
    if (year === result.latest)
      await link('tax_has_authority', name, authority);
    for (const source of sources) {
      if (source !== sources[0])
        await link(
          'tax_has_source_http_request',
          name,
          'source_http_request_' + source,
        );
      await link('tax_has_file', name, 'file_' + source);
    }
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
