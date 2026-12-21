import * as cheerio from 'cheerio';
const required = ['assessment'];
const invalid = Symbol('invalid');
const isPin = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const placeholder =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:IL |US |ILLINOIS )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) \d+[A-Z]?$/.test(
        name,
      )) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalid;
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
      /^(?:IL |US |ILLINOIS )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(street, csz) {
  if (typeof street !== 'string' || /[\r\n]/.test(street.trim())) throw invalid;
  const place =
    csz == null
      ? null
      : /^([A-Z][A-Z '-]+),? IL (\d{5}(?:-\d{4})?)$/.exec(clean(csz));
  if (!place || typeof csz !== 'string' || !/^60[0-9]{3}/.test(place[2]))
    throw invalid;
  const marker =
    /(?:^| )(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const line = clean(street),
    unit = marker.exec(line)?.[1] || '';
  if (/\b(?:HIGHWAY|HWY|ROUTE|RT|RTE) #/.test(line)) throw invalid;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post =
    words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = words.length > 1 && suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit,
      place?.[1] || '',
      place?.[2] || '',
      'IL',
    ),
    county_name: 'McHenry',
  };
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const names = archive.captures.map((c) => c?.name).sort();
  if (
    names.length !== required.length ||
    names.some((n, i) => n !== required[i])
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let record;
  try {
    record = verify(ctx, archive);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');

    throw e;
  }
  if (record.skip) return ctx.skip(record.skip);
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = required[0], name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await write(ctx, record, entity, link);
}
function page(ctx, archive, base) {
  const req = archive.captures[0]?.request;
  if (
    req?.method !== 'GET' ||
    typeof req.url !== 'string' ||
    !req.url.startsWith(base) ||
    req.headers != null ||
    req.body != null ||
    req.json != null ||
    req.multiValueQueryString != null
  )
    throw invalid;
  const $ = cheerio.load(ctx.readCaptureBytes(required[0]).toString());
  if (
    !/McHenry County, IL/i.test($('title').text()) ||
    $('input[type=password]').length
  )
    throw invalid;
  return { $, url: req.url };
}
function traceSite(ctx, street, place, site) {
  for (const field of [
    'street_name',
    'street_number',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
    'route_number',
    'city_name',
    'postal_code',
    'plus_four_postal_code',
    'state_code',
  ])
    if (site[field])
      ctx.map(
        required[0],
        [
          'city_name',
          'postal_code',
          'plus_four_postal_code',
          'state_code',
        ].includes(field)
          ? place
          : street,
        { entity: 'normalized_address', field },
      );
}
const origin = 'https://co-mchenry-il.smartgovcommunity.com';
const parcelPath =
  /^\/Parcels\/ParcelDetail\/Index\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;
function parcelId($, path) {
  const key = parcelPath.exec(path)?.[1];
  const title = $('.min-template-content-title');
  if (
    !key ||
    $('input#Id').length !== 1 ||
    $('input#Id').attr('value') !== key ||
    title.length !== 1
  )
    return null;
  return /^Parcel Detail:\s*(\d{2}-\d{2}-\d{3}-\d{3})(?:\s|$)/.exec(
    title.text().trim(),
  )?.[1];
}
function verify(ctx, archive) {
  const { $, url } = page(ctx, archive, origin);
  const pin = parcelId($, url.slice(origin.length));
  if (
    !isPin(pin) ||
    pin !== archive.request_identifier ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== pin)
  )
    throw invalid;
  const status = $('.alert-label')
    .filter((_, e) => $(e).text().trim() === 'Status:')
    .next()
    .text()
    .trim();
  if (status === 'Inactive') return { skip: 'INACTIVE_PARCEL' };
  if (status !== 'Active') throw invalid;
  const address = $(
    '.permit-alert-container .alert-label:contains("Address:") + address',
  );
  if (address.length !== 1 || clean(address.prev().text()) !== 'ADDRESS:')
    throw invalid;
  const lines = address
    .html()
    .split(/<br\s*\/?>/i)
    .map((s) => clean(cheerio.load(s).text()))
    .filter(Boolean);
  if (lines.length !== 2 || !/, IL 60\d{3}(?:-\d{4})?$/.test(lines[1]))
    throw invalid;
  const site = siteAddress(...lines);
  // Parse only the literal map point, never execute portal scripts.
  const scripts = $('script:contains("window.ParcelDetailMapV4Point =")');
  const match =
    /^\s*window\.ParcelDetailMapV4Point = (\{[^\r\n]+\});\s*$/m.exec(
      scripts.text(),
    );
  if (scripts.length !== 1 || !match) throw invalid;
  let point;
  try {
    point = JSON.parse(match[1]);
  } catch {
    throw invalid;
  }
  if (
    clean(point?.label) !== lines[0] ||
    !/^42\.\d+$/.test(point.latitude) ||
    !/^\-88\.\d+$/.test(point.longitude)
  )
    throw invalid;
  const latitude = Number(point.latitude),
    longitude = Number(point.longitude);
  if (
    latitude < 42.1534 ||
    latitude > 42.49519 ||
    longitude < -88.70743 ||
    longitude > -88.19824
  )
    throw invalid;
  const location = {
    latitude,
    longitude,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  };
  const label = $('.alert-label').filter(
    (_, e) => clean($(e).text()) === 'LEGAL DESCRIPTION:',
  );
  if (label.length > 1) throw invalid;
  const legal = label.length
    ? label.parent().clone().children().remove().end().text().trim() || null
    : null;
  const prop = {
    parcel_identifier: pin,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  for (const [name, field] of [
    ['Zone', 'zoning'],
    ['Subdivision', 'subdivision'],
  ]) {
    const el = $('.permit-alert-container .alert-label')
      .filter((_, e) => $(e).text().trim() === name + ':')
      .next('.alert-value');
    if (el.length > 1) throw invalid;
    if (el.text().trim()) prop[field] = el.text().trim();
  }
  const table = $('#tax-records-section table');
  if (!table.length) return { skip: 'NO_ASSESSMENTS' };
  if (
    table.length !== 1 ||
    clean(table.find('thead').text()) !==
      'YEAR TAXABLE ASSESSED VALUE CLASS TAX CODE TAX STATUS'
  )
    throw invalid;
  const rows = [],
    years = new Set();
  table.find('tbody tr').each((i, e) => {
    const t = $(e).children('td'),
      year = clean(t.eq(0).text()),
      value = clean(t.eq(1).text());
    if (
      t.length !== 5 ||
      !/^\d{4}$/.test(year) ||
      years.has(year) ||
      !/^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(value)
    )
      throw invalid;
    years.add(year);
    const amount = Number(value.replace(/[$,]/g, ''));
    if (!Number.isSafeInteger(Math.round(amount * 100))) throw invalid;
    // 2099 appears on active parcels. It does not establish a real roll year.
    if (
      year !== '2099' &&
      (+year < 1800 || +year > new Date().getUTCFullYear() + 1)
    )
      throw invalid;
    rows.push({
      tax_year: year === '2099' ? null : Number(year),
      property_taxable_value_amount: amount,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    });
  });
  if (!rows.length) return { skip: 'NO_ASSESSMENTS' };
  return {
    prop,
    site,
    location,
    rows,
    file: {
      name: 'McHenry County SmartGov assessment ' + pin,
      original_url: url,
    },
  };
}
async function write(ctx, { prop, site, location, rows, file }, entity, link) {
  traceSite(
    ctx,
    '.permit-alert-container .alert-label:contains("Address:") + address',
    '.permit-alert-container .alert-label:contains("Address:") + address',
    site,
  );
  ctx.map('assessment', '.min-template-content-title', {
    entity: 'property',
    field: 'parcel_identifier',
  });
  if (prop.property_legal_description_text)
    ctx.map(
      'assessment',
      '.permit-alert-container .span9:has(.alert-label:contains("Legal"))',
      { entity: 'property', field: 'property_legal_description_text' },
    );
  for (const [name, field] of [
    ['Zone', 'zoning'],
    ['Subdivision', 'subdivision'],
  ])
    if (prop[field])
      ctx.map(
        'assessment',
        '.permit-alert-container .alert-label:contains("' +
          name +
          ':") + .alert-value',
        { entity: 'property', field },
      );
  await entity('property', prop);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  for (const field of ['latitude', 'longitude'])
    ctx.map(
      'assessment',
      'script:contains("window.ParcelDetailMapV4Point =")',
      { entity: 'location', field },
    );
  await link(
    'property_has_location',
    'property',
    await entity('location', location),
  );
  await link('property_has_file', 'property', await entity('file', file));
  for (const [i, row] of rows.entries()) {
    const name = 'tax_' + i;
    for (const [field, col] of [
      ['tax_year', 1],
      ['property_taxable_value_amount', 2],
    ])
      if (row[field] != null)
        ctx.map(
          'assessment',
          '#tax-records-section table tbody tr:nth-child(' +
            (i + 1) +
            ') td:nth-child(' +
            col +
            ')',
          { entity: name, field },
        );
    await link(
      'property_has_tax',
      'property',
      await entity('tax', row, 'assessment', name),
    );
    await link('tax_has_file', name, 'file');
  }
}
