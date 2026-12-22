const url =
  'https://services2.arcgis.com/CfhoRi2v351nuUH7/arcgis/rest/services/DC_OL_DCPIAdvanced_VIEW/FeatureServer/6/query';
function where(id) {
  return "TAXPIN='" + id + "'";
}
function identifier(r) {
  if (
    r.Parcel_Status !== 'A' ||
    (r.PICTURE_ID && r.PICTURE_ID.replaceAll('-', '') !== r.TAXPIN) ||
    (r.PLAT_ID && !r.TAXPIN.startsWith(r.PLAT_ID))
  )
    throw Error('Inactive or conflicting Dakota PIN');
  return r.TAXPIN;
}

function parcelQuery(id) {
  if (typeof id !== 'string' || !/^(?!0{12})\d{12}$/.test(id))
    throw invalidSourceRecord;
  return { where: [where(id)], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] };
}
function getRow(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  return data.features[0].attributes;
}

function sales(r) {
  // The property layer reports both improved and vacant transfers.
  return rows(
    [
      [r.SALE_DATE, r.SALE_VALUE, r.SALE_YR],
      [r.VSALES_DATE, r.VSALE_VAL, r.VSALE_YR],
    ],
    r.Legal,
  );
}
function countWhere(date, price) {
  return (
    "(SALE_DATE=DATE '" +
    date +
    "' AND SALE_VALUE=" +
    price +
    ") OR (VSALES_DATE=DATE '" +
    date +
    "' AND VSALE_VAL=" +
    price +
    ')'
  );
}

function rows(entries, legal) {
  const result = [];
  for (const [stamp, amount, year] of entries) {
    if (stamp == null || stamp === 0 || stamp === -9999) {
      if (amount > 0 || year > 0) throw invalidSourceRecord;
      continue;
    }
    if (!Number.isSafeInteger(stamp) || stamp % 86400000 !== 0)
      throw Error('Invalid sale timestamp');
    const date = new Date(stamp).toISOString().slice(0, 10);
    if (
      date < '1901-01-01' ||
      date > '2099-12-31' ||
      (year > 0 && Number(date.slice(0, 4)) !== year)
    )
      throw invalidSourceRecord;
    const price =
      Number.isSafeInteger(amount) &&
      amount > 0 &&
      !/\b(MULTI(?:PLE)?[- ]?(?:PARCEL|PID|PROPERTY)|BULK SALE|PARCELS|PIDS)\b/i.test(legal)
        ? amount
        : null;
    const prev = result.find((x) => x.date === date);
    if (prev && prev.price !== price) throw invalidSourceRecord;
    if (!prev)
      result.push({
        date,
        price,
        query: price
          ? { where: [countWhere(date, price)], returnCountOnly: ['true'], f: ['json'] }
          : null,
      });
  }
  if (!result.length) throw Error('No dated Dakota sale');
  return result.sort((a, b) => (a.date < b.date ? 1 : -1));
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => clean(v).toUpperCase();
const invalid =
  /\b(?:UNKNOWN|NOT AVAILABLE|UNDETERMINED|TBD|NONE|UNASSIGNED|UNNAMED|UNAVAILABLE|NULL|UNADDRESSED|N A|NA|MULTIPLE|VARIOUS|NO (?:ADDRESS|SITUS|STREET|VALUE)|NOT ASSIGNED|VACANT|LOT|BLOCK|BOX|PENDING|UNK|TBA)\b/;
const suffixes = {
  AVENUE: 'Ave',
  STREET: 'St',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  COURT: 'Ct',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TRAIL: 'Trl',
  PATH: 'Path',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TERRACE: 'Ter',
  HIGHWAY: 'Hwy',
  POINT: 'Pt',
  PASS: 'Pass',
  COVE: 'Cv',
  RIDGE: 'Rdg',
  LOOP: 'Loop',
  SQUARE: 'Sq',
  CROSSING: 'Xing',
  WALK: 'Walk',
  RUN: 'Run',
  GROVE: 'Grv',
  GLEN: 'Gln',
  CURVE: 'Curv',
};
const dirs = {
  NORTH: 'N',
  SOUTH: 'S',
  WEST: 'W',
  EAST: 'E',
  NORTHEAST: 'NE',
  SOUTHEAST: 'SE',
  NORTHWEST: 'NW',
  SOUTHWEST: 'SW',
};
function code(map, s) {
  const v = upper(s);
  if (!v) return null;
  const out = Object.hasOwn(map, v)
    ? map[v]
    : Object.values(map).find((x) => x.toUpperCase() === v);
  if (!out) throw Error('Unmapped street type or direction');
  return out;
}
function address(number, name, type, pre, post, unit, city, municipality, zip, plus, legal) {
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    invalid.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|AND|OR|\d+|N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    throw invalidSourceRecord;
  if (!type || !city || !/^5[56]\d{3}$/.test(zip) || (plus && !/^\d{4}$/.test(plus)))
    throw Error('Missing or invalid postal site');
  for (const town of [city, municipality])
    if (town && (!/^[A-Z][A-Z '-]+$/.test(town) || invalid.test(town)))
      throw Error('Invalid site city');
  if (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$/.test(unit) || invalid.test(unit)))
    throw invalidSourceRecord;
  const explicit = upper(legal).match(/^(?:UNIT|APT) (?:NO\.? )?#?([A-Z0-9-]+)\b/);
  if (explicit && explicit[1] !== unit) throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'MN',
    county_name: 'Dakota',
    city_name: city,
    municipality_name: municipality || null,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    street_number: number,
    street_name: name,
    street_suffix_type: code(suffixes, type),
    street_pre_directional_text: code(dirs, pre),
    street_post_directional_text: code(dirs, post),
    unit_identifier: unit || null,
    route_number: null,
  };
}
function parseLine(line, city, municipality, zip, plus, legal) {
  const parts = /^([1-9]\d*) (.+?)(?: (?:# *|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
    upper(line),
  );
  if (!parts) throw Error('Unreadable site address');
  const words = parts[2].split(' ');
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const type = words.pop();
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  return address(
    parts[1],
    words.join(' '),
    type,
    pre,
    post,
    parts[3],
    city,
    municipality,
    zip,
    plus,
    legal,
  );
}

function fields(r) {
  const postal = /^([A-Z '-]+) MN (5[56]\d{3})(?:-(\d{4}))?$/.exec(upper(r.P_CITY_ST_ZIP));
  if (!postal) throw Error('Missing situs city or ZIP');
  const street = upper(r.SITEADDRESS);
  const site = parseLine(street, postal[1], upper(r.MUNICIPALITY), postal[2], postal[3], r.Legal);
  const line = upper(r.PHOUSE) + ' ' + upper(r.PSTREET);
  if (
    line !== street &&
    !(
      site.unit_identifier &&
      line === street.replace(/ (?:# *|UNIT |SUITE |STE |APT )[A-Z0-9-]+$/, '')
    )
  )
    throw invalidSourceRecord;
  const pls = /SECTION (\d+)-(\d+)-(\d+)$/.exec(upper(r.PLS_LOC));
  const pair = /^(\d+) (\d+)$/.exec(clean(r.LotBlk));
  const loc = {
    lot: pair?.[1] || null,
    block: pair?.[2] || null,
    section: positiveText(pls?.[1]),
    township: positiveText(pls?.[2]),
    range: positiveText(pls?.[3]),
  };
  if (r.YEAR_BUILT > 0 && r.YRBUILT > 0 && r.YEAR_BUILT !== r.YRBUILT)
    throw Error('Conflicting build years');
  return {
    site,
    loc,
    legal: clean(r.Legal),
    plat: clean(r.Plat),
    dwell: upper(r.DWELL_TYPE),
    usage: upper(r.USE1_DESC),
    mixed: !!r.USE2_DESC || !!r.MULTI_USE,
    built: r.YEAR_BUILT || r.YRBUILT,
    area: r.FNSHD_SF,
  };
}

function positiveText(v) {
  return /^\d+$/.test(v) && Number(v) > 0 ? String(Number(v)) : null;
}
function property(pid, f) {
  const legal = [f.legal, f.plat].filter(Boolean);
  if (!f.legal && f.loc.lot)
    legal.unshift('Lot ' + f.loc.lot + (f.loc.block ? ', Block ' + f.loc.block : ''));
  const p = {
    parcel_identifier: pid,
    property_legal_description_text: f.legal || f.loc.lot ? legal.join(', ') : null,
    property_type: 'LandParcel',
  };
  if (f.plat) p.subdivision = f.plat;
  if (!f.mixed) {
    if (/^RESIDENTIAL\b/.test(f.usage)) p.property_usage_type = 'Residential';
    if (f.usage === 'APARTMENT') {
      p.property_type = 'Apartment';
      p.property_usage_type = 'Residential';
    }
    if (f.usage === 'COMMERCIAL') p.property_usage_type = 'Commercial';
    if (f.usage === 'INDUSTRIAL') p.property_usage_type = 'Industrial';
    if (f.dwell === 'S.FAM.RES') p.property_type = 'SingleFamily';
    if (f.dwell === 'TWIN HOME') {
      p.property_type = 'SingleFamily';
      p.structure_form = 'SingleFamilySemiDetached';
    }
    if (f.dwell === 'TOWNHOUSE') {
      p.property_type = 'Townhouse';
      p.structure_form = 'TownhouseRowhouse';
    }
    if (f.dwell === 'CONDO' || f.dwell === 'CONDOMINIUM') p.property_type = 'Condominium';
    if (f.dwell === 'DUPLEX') p.property_type = 'Duplex';
  }
  if (Number.isSafeInteger(f.built) && f.built > 1700 && f.built < 2100) {
    p.property_structure_built_year = f.built;
    p.build_status = 'Improved';
  }
  if (Number.isSafeInteger(f.units) && f.units > 0) p.number_of_units = f.units;
  if (Number.isSafeInteger(f.area) && f.area >= 10 && p.property_usage_type === 'Residential')
    p.livable_floor_area = String(f.area);
  return p;
}

async function mapPreparedRecord({ input, readCapture, writeRelationship, writeJson }) {
  const captures = input.captures.captures;
  let seq = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  async function source(name, expected) {
    const found = captures.filter((c) => c.name === name);
    const req = found[0]?.request,
      q = req?.multiValueQueryString;
    if (
      found.length !== 1 ||
      !input.capture_documents[name] ||
      req?.method !== 'GET' ||
      req.url !== url ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
    )
      throw Error('Unexpected capture request');
    const key = 'source_http_request_' + name;
    await writeJson(key, req);
    await link('source_http_request_has_source_document', key, input.capture_documents[name]);
  }
  async function add(type, value, key = type, names = ['parcel']) {
    await writeJson(key, value);
    for (const n of names)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + n);
    return key;
  }
  const data = JSON.parse(await readCapture('parcel'));
  const row = getRow(data),
    pid = identifier(row);
  await source('parcel', parcelQuery(pid));
  const f = fields(row),
    p = property(pid, f);
  await add('property', p);
  await add('normalized_address', f.site);
  await link('property_has_address', 'property', 'normalized_address');
  if (!Object.values(f.loc).some(Boolean)) throw Error('No cadastral location');
  {
    await add('location', f.loc);
    await link('property_has_location', 'property', 'location');
  }
  const original_url =
    url +
    '?' +
    Object.entries(parcelQuery(pid))
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v)
            .replaceAll('*', '%2A')
            .replaceAll("'", '%27')
            .replaceAll('%20', '+'),
      )
      .join('&');
  await add('file', {
    name: 'Dakota parcel ' + pid + ' (JSON)',
    original_url,
    file_format: null,
    document_type: null,
    ipfs_url: null,
  });
  await link('property_has_file', 'property', 'file');

  let expected = 1;
  for (const [i, s] of sales(row).entries()) {
    const sale = { ownership_transfer_date: s.date };
    const names = ['parcel'];
    if (s.query) {
      const name = 'allocation' + i;
      await source(name, s.query);
      expected++;
      names.push(name);
      const result = JSON.parse(await readCapture(name));
      if (
        result.error ||
        result.exceededTransferLimit ||
        !Number.isSafeInteger(result.count) ||
        result.count < 1
      )
        throw Error('Invalid allocation count');
      // A repeated date and consideration may cover multiple parcels.
      if (result.count === 1) sale.purchase_price_amount = s.price;
    }
    const key = await add('sales_history', sale, 'sales_history_' + i, names);
    // Only one primary sale edge is available. Keep the evidence edges on earlier sales.
    if (!i) {
      await link('property_has_sales_history', 'property', key);
      await link('sales_history_has_file', key, 'file');
    }
  }
  if (captures.length !== expected) throw invalidSourceRecord;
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
