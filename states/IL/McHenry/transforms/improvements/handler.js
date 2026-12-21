import * as cheerio from 'cheerio';
const required = ['permit'];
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
const landing = origin + '/PermittingPublic/PermitLandingPagePublic/Index/';
const validKey = (k) =>
  typeof k === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(k);
const validNumber = (s) =>
  typeof s === 'string' && /^[A-Z0-9][A-Z0-9./ -]{0,59}$/.test(s);
function validDate(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function iso(s) {
  const date = s.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2');
  return validDate(date) ? date : null;
}
const rec = 'td[aria-label="Record number"] > span';
function checkPage($, number, key) {
  return (
    validNumber(number) &&
    validKey(key) &&
    $('input#Id').length === 1 &&
    $('input#Id').attr('value') === key &&
    $(rec).length === 1 &&
    $(rec).text().trim() === number
  );
}
const left = '.case-main-section-table-left';
const street = left + ' tr:nth-child(2) td:first-child span';
const place = left + ' tr:nth-child(3) td:first-child span';
const parcel = left + ' a[aria-label^="parcel "]';
function workType(title) {
  if (title === 'FENCE PERMIT (PRIVACY FENCE)') return 'Fencing';
  if (title === 'RESIDENTIAL SWIMMING POOL OR HOT TUB')
    return 'PoolSpaInstallation';
  if (title === 'DEMOLITION') return 'Demolition';
  if (/^(RESIDENTIAL|COMMERCIAL) ADDITION$/.test(title))
    return 'BuildingAddition';
  if (/^(RESIDENTIAL|COMMERCIAL) .*\bSOLAR\b/.test(title)) return 'Solar';
  if (title === 'COMMERCIAL RE-ROOF') return 'Roofing';
  if (/^(RESIDENTIAL|COMMERCIAL) SERVICE UPGRADES?$/.test(title))
    return 'GeneralBuilding';
  if (
    /^RESIDENTIAL (ACCESSORY STRUCTURE|SINGLE FAMILY RESIDENCE|ALTERATION|DECKS, GAZEBOS, PERGOLAS, & COVERED PORCHES)$/.test(
      title,
    )
  )
    return 'ResidentialConstruction';
  if (
    /^COMMERCIAL (ACCESSORY STRUCTURE|NEW STRUCTURE|ALTERATION|DECKS, GAZEBOS, PERGOLAS, & COVERED PORCHES)$/.test(
      title,
    )
  )
    return 'CommercialConstruction';
  return null;
}
function verify(ctx, archive) {
  const { $, url } = page(ctx, archive, landing);
  const number = archive.request_identifier;
  if (
    !checkPage($, number, url.slice(landing.length)) ||
    $('.case-header-title').length !== 1
  )
    throw invalid;
  const title = clean($('.case-header-title').text()),
    type = workType(title);
  if (!type) return { skip: 'UNSUPPORTED_PERMIT_TYPE' };
  if (
    $(street).length !== 1 ||
    $(place).length !== 1 ||
    $(parcel).length !== 1 ||
    $(left + ' tr:first-child td:first-child')
      .text()
      .trim() !== 'Location'
  )
    throw invalid;
  const pin = $(parcel).text().trim();
  if (!isPin(pin) || $(parcel).attr('aria-label') !== 'parcel ' + pin)
    throw invalid;
  const site = siteAddress($(street).text(), $(place).text());
  const selectors = {};
  function date(label) {
    const cells = $(
      '.case-main-section-table-right td.project-section-field-label',
    ).filter((_, e) => $(e).text().trim() === label);
    if (cells.length !== 1 || cells.next().length !== 1) throw invalid;
    const value = cells.next().text().trim();
    selectors[label] =
      '.case-main-section-table-right td:contains("' + label + '") + td';
    if (value === '- -' || !value) return null;
    const d = iso(value);
    if (!d) throw invalid;
    return d;
  }
  const issued = date('Issued'),
    closed = date('Closed'),
    submitted = date('Submitted');
  if (
    !issued ||
    (closed && closed < issued) ||
    (submitted && submitted > issued)
  )
    throw invalid;
  const state = clean($('.case-header-status-badge').text());
  if ((state === 'CLOSED') !== Boolean(closed)) throw invalid;
  // Closing a permit does not prove work completion or a final inspection.
  const job = {
    permit_number: number,
    improvement_type: type,
    improvement_action: title.endsWith(' ADDITION')
      ? 'Addition'
      : title.endsWith(' ALTERATION')
        ? 'Alteration'
        : title === 'DEMOLITION'
          ? 'Remove'
          : title === 'COMMERCIAL NEW STRUCTURE'
            ? 'New'
            : null,
    improvement_status: state === 'ISSUED' ? 'Permitted' : null,
    completion_date: null,
    contractor_type: null,
    permit_issue_date: issued,
    application_received_date: submitted,
    permit_close_date: closed,
  };
  return {
    job,
    selectors,
    site,
    pin,
    file: {
      original_url: url,
      name: 'McHenry County permit ' + number,
      document_type: 'BuildingPermit',
    },
  };
}
async function write(ctx, { job, selectors, site, pin, file }, entity, link) {
  traceSite(ctx, street, place, site);
  for (const [field, sel] of Object.entries({
    permit_number: rec,
    improvement_type: '.case-header-title',
    improvement_action: '.case-header-title',
    improvement_status: '.case-header-status-badge',
    permit_issue_date: selectors.Issued,
    permit_close_date: selectors.Closed,
    application_received_date: selectors.Submitted,
  }))
    if (job[field])
      ctx.map('permit', sel, { entity: 'property_improvement', field });
  ctx.map('permit', parcel, { entity: 'parcel', field: 'parcel_identifier' });
  const id = await entity('property_improvement', job);
  await link(
    'parcel_has_property_improvement',
    await entity('parcel', { parcel_identifier: pin }),
    id,
  );
  await link(
    'property_improvement_has_address',
    id,
    await entity('normalized_address', site),
  );
  await link('property_improvement_has_file', id, await entity('file', file));
}
