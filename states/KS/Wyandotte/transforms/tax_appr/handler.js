import { load } from 'cheerio';
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|WITHHELD|CONFIDENTIAL|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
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
function address(number, pre, name, type, post, unit, city, zip, state = 'KS') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:KS |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:KS |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function site(raw) {
  const match = /^([^,]+), ([A-Z ]+), KS (66\d{3}(?:-\d{4})?)$/.exec(
    clean(raw),
  );
  if (
    !match ||
    !['KANSAS CITY', 'BONNER SPRINGS', 'EDWARDSVILLE', 'LAKE QUIVIRA'].includes(
      match[2],
    ) ||
    !/^(?:6610[1-69]|6611[12]|66012|66217)(?:-\d{4})?$/.test(match[3])
  )
    throw Error('Missing or conflicting Wyandotte situs locality');
  const unit = /(?: |, )(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/;
  const words = match[1].replace(unit, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit.exec(match[1])?.[1] || '',
      match[2],
      match[3],
    ),
    county_name: 'Wyandotte',
  };
}
const origin = 'https://appr.wycokck.org/';
const search = origin + 'Proxy/Search/Properties/advancedsearch';
const detail = origin + 'Property-Detail/PropertyQuickRefID/';
const roll = 2026;
const body = (id) =>
  'pn=1&ParcelID=' +
  id +
  '&ty=' +
  roll +
  '&pvty=' +
  roll +
  '&pt=RP&st=0&so=0&pStatus=Active';
function record(data, id) {
  const a = data.ResultList?.[0];
  // Active search may return one row for each owner of the same real property.
  // Require identical property facts and a distinct party for each row.
  const rows = data.ResultList;
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length !== data.RecordCount ||
    new Set(rows.map((r) => r.PartyQuickRefID)).size !== rows.length
  )
    throw invalidSourceRecord;
  const same = rows.every(
    (r) =>
      Object.keys(r).length === Object.keys(a).length &&
      Object.keys(a).every(
        (key) =>
          [
            'PartyQuickRefID',
            'OwnerQuickRefID',
            'OwnerName',
            'OwnerFullAddress',
          ].includes(key) || a[key] === r[key],
      ),
  );
  if (
    !same ||
    !/^\d{6}$/.test(id) ||
    data.HasMoreData !== false ||
    a.ParcelID !== id ||
    a.LegacyID !== id ||
    a.TaxYear !== roll ||
    a.PropertyValueTaxYear !== roll ||
    a.PropertyType !== 'Real' ||
    !/^R[1-9]\d*$/.test(a.PropertyQuickRefID) ||
    !/^105-[0-9.-]+$/.test(a.PropertyNumber) ||
    !a.LegalDescription ||
    !a.SitusAddress
  )
    throw invalidSourceRecord;
  site(a.SitusAddress);
  return a;
}
function verify($, a) {
  const field = (name) => clean($('[id$="_td' + name + '"]').text());
  const primary = $('[id$="_tblAllAddressesData"] tr').not('.table-headers');
  if (
    field('PropertyID') !== a.PropertyQuickRefID ||
    field('ParcelID') !== a.ParcelID ||
    field('GIMapNumber') !== a.ParcelID ||
    field('GIPropertyID') !== a.PropertyNumber ||
    field('GITitle') !== roll + ' GENERAL INFORMATION' ||
    field('PropertyAddress') !== clean(a.SitusAddress) ||
    primary.length !== 1 ||
    clean(primary.children().first().text()) !== 'PRIMARY ADDRESS' ||
    clean(primary.children().last().text()) !== clean(a.SitusAddress) ||
    field('GILegalDescription') !== clean(a.LegalDescription)
  )
    throw invalidSourceRecord;
  return field;
}
function money(value) {
  if (value === '-') return null;
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(value))
    throw Error('Invalid appraisal or tax amount');
  return Number(value.slice(1).replaceAll(',', ''));
}
function taxHistory($, a, building) {
  const years = new Map();
  function forYear(y) {
    if (!/^\d{4}$/.test(y) || +y < 1800 || +y > roll)
      throw Error('Invalid roll year');
    if (!years.has(y))
      years.set(y, {
        tax_year: +y,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      });
    return years.get(y);
  }
  function rows(table) {
    return table.children('tbody').children('tr').toArray();
  }
  const cells = (r) =>
    $(r)
      .children('th,td')
      .toArray()
      .map((c) => clean($(c).text()));
  function tableRows(name, header) {
    const all = rows($('[id$="_tbl' + name + '"]'));
    if (!all.length || cells(all.shift()).join('|') !== header)
      throw Error('Unexpected ' + name + ' table');
    return all;
  }
  const values = "YEAR|APPRAISED VALUE|ASSESSED VALUE|ADD'L INFO";
  for (const table of ['CurrentAppraisedValueData', 'ValueHistoryDataRP']) {
    const entries = tableRows(table, values);
    if (
      entries.length % 2 ||
      (table === 'CurrentAppraisedValueData' && entries.length !== 2)
    )
      throw Error('Incomplete property values');
    for (let i = 0; i < entries.length; i += 2) {
      const [y, app, ass] = cells(entries[i]),
        t = forYear(y);
      const market = money(app),
        assessed = money(ass);
      if (
        t.property_market_value_amount != null ||
        market == null ||
        (table === 'CurrentAppraisedValueData' &&
          (+y !== roll || a.PropertyValue !== market))
      )
        throw Error('Conflicting appraisal year or amount');
      t.property_market_value_amount = market;
      if (assessed != null) t.property_assessed_value_amount = assessed;
      const breakdown = rows($(entries[i + 1]).find('table'));
      if (
        cells(breakdown.shift()).join('|') !==
          'CLASS|APPRAISED LAND|APPRAISED BUILDING|APPRAISED TOTAL|ASSESSED LAND|ASSESSED BUILDING|ASSESSED TOTAL' ||
        !breakdown.length
      )
        throw Error('Unexpected value breakdown');
      const parts = breakdown.map((r) => cells(r).slice(1).map(money));
      // Class rows may show a dash for a component where the other equals the printed total.
      for (const p of parts) {
        if (p[1] === null && p[0] != null && p[0] === p[2]) p[1] = 0;
        if (p[0] === null && p[1] != null && p[1] === p[2]) p[0] = 0;
      }
      const sum = (index) =>
        parts.every((p) => p[index] != null)
          ? parts.reduce((s, p) => s + p[index], 0)
          : null;
      if (
        sum(2) !== market ||
        sum(5) !== assessed ||
        sum(0) == null ||
        sum(1) == null ||
        sum(0) + sum(1) !== market
      )
        throw Error('Conflicting value details');
      t.property_land_amount = sum(0);
      t.property_building_amount = sum(1);
      if (+y === roll && building) {
        // MS building value and replacement cost new less depreciation are dwelling-only figures.
        if (building.cost != null)
          t.building_replacement_cost_amount = building.cost;
        if (building.rcnld != null)
          t.building_depreciated_value_amount = building.rcnld;
      }
    }
  }
  const bills = tableRows(
    'TaxRollData',
    'RATE SHEET|YEAR|TD RATE|GENERAL TAXES|SPECIAL TAXES|FEES DUE|TOTAL DUE',
  );
  for (const row of bills) {
    const data = cells(row);
    if (
      data.join('|') === '-|0|0.0|$0.00|$0.00|$0.00|$0.00' &&
      bills.length === 1
    )
      continue;
    const [, y, rate, general, special] = data,
      t = forYear(y);
    if (
      data.length !== 7 ||
      !/^\d+(?:\.\d+)?$/.test(rate) ||
      t.millage_rate != null
    )
      throw Error('Duplicate or invalid tax roll');
    t.millage_rate = Number(rate);
    const base = money(general),
      extra = money(special);
    // Total due is an outstanding balance. Fees are not taxes.
    if (base != null && extra != null)
      t.yearly_tax_amount = Math.round((base + extra) * 100) / 100;
  }
  return [...years.values()];
}
function residence($) {
  const b = $('[id$="_tblResidentialBuildingData"]');
  if (!b.length) return null;
  const values = b.find(
    '.residential-building-table-column1.table-responsive-cell',
  );
  if (values.length !== 1) throw Error('Ambiguous residential building count');
  const [year, cost, rcnld, main, total] = values
    .parent()
    .children()
    .toArray()
    .map((x) => clean($(x).text()));
  const details = {},
    components = [];
  for (const el of b
    .find('td.residential-building-detail-field-label')
    .toArray()) {
    const key = clean($(el).text()),
      v = clean($(el).next().text());
    if (key === 'COMPONENT')
      components.push({
        name: v,
        units: clean($(el).parent().next().children().eq(1).text()),
        percent: Number(clean($(el).parent().next().children().eq(3).text())),
      });
    else if (!['UNITS', 'PERCENT'].includes(key)) details[key] = v;
  }
  return {
    year,
    cost: money(cost),
    rcnld: money(rcnld),
    main,
    total,
    details,
    components,
  };
}
async function mapPreparedRecord(ctx) {
  const { input, writeJson, writeRelationship, readCaptureBytes } = ctx;
  const caps = input.captures.captures;
  const text = (k) => readCaptureBytes(k).toString();
  const check = (i, name, url, body) => {
    const c = caps[i],
      r = c?.request;
    if (
      c?.name !== name ||
      r?.method !== (body ? 'POST' : 'GET') ||
      r.url !== url ||
      r.body !== body ||
      Object.keys(r.multiValueQueryString || {}).length ||
      !input.capture_documents?.[name]
    )
      throw Error('Inconsistent ' + name + ' capture');
  };
  const id = /&ParcelID=(\d{6})&/.exec(caps[0]?.request?.body)?.[1];
  if (!id || caps.length !== 2) throw invalidSourceRecord;
  check(0, 'search', search, body(id));
  const a = record(JSON.parse(text('search')), id);
  check(1, 'detail', detail + a.PropertyQuickRefID);
  const html = text('detail'),
    $ = load(html),
    field = verify($, a);
  const building = residence($),
    taxes = taxHistory($, a, building);
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  const source = (k) => 'source_http_request_' + k;
  async function entity(type, obj, index = '', sources = ['detail']) {
    const key = type + index;
    await writeJson(key, obj);
    for (const src of sources)
      await link(type + '_has_source_http_request', key, source(src));
    return key;
  }
  for (const cap of caps) {
    await writeJson(source(cap.name), cap.request);
    await link(
      'source_http_request_has_source_document',
      source(cap.name),
      input.capture_documents[cap.name],
    );
  }
  const desc = a.LegalDescription.trim().replace(/\s+/g, ' ');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: desc,
    property_type: 'LandParcel',
  };
  if (a.Subdivision && /[a-z]/i.test(a.Subdivision))
    property.subdivision = a.Subdivision;
  if (field('GIPropertyType') === 'RESIDENTIAL')
    property.property_usage_type = 'Residential';
  if (field('GILBCSDescription') === 'SINGLE FAMILY RESIDENCE (DETACHED)') {
    property.property_type = 'SingleFamily';
    property.structure_form = 'SingleFamilyDetached';
  }
  if (building) {
    if (building.details['RESIDENCE TYPE'] === 'TOWN HOUSE') {
      property.property_type = 'Townhouse';
      property.structure_form = 'TownhouseRowhouse';
    }
    if (building.details['RESIDENCE TYPE'] === 'SINGLE-FAMILY RESIDENCE')
      property.property_type = 'SingleFamily';
    if (/^(?:18|19|20)\d{2}$/.test(building.year) && +building.year <= roll)
      property.property_structure_built_year = Number(building.year);
    if (
      /^[1-9][0-9,]+$/.test(building.total) &&
      building.total === building.details['CALCULATED AREA']
    )
      property.livable_floor_area = building.total.replaceAll(',', '');
  }
  const siteAddress = site(a.SitusAddress);
  const baseSources = ['search', 'detail'];
  const add = async (type, data, suffix = '', sources) =>
    link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      await entity(type, data, suffix, sources),
    );

  await entity('property', property, '', baseSources);
  await add('normalized_address', siteAddress, '', baseSources);
  const loc = /\bS(\d+), T(\d+), R(\d+)\b/.exec(desc);
  if (loc)
    await add(
      'location',
      {
        section: loc[1],
        township: loc[2],
        range: loc[3],
        block: /, B(\d+) /.exec(desc)?.[1] || null,
        lot: /, (?:B\d+ )?L(?:OT )?([A-Z0-9]+)$/.exec(desc)?.[1] || null,
      },
      '',
      baseSources,
    );
  await add('file', {
    name:
      'Wyandotte County real property value and tax detail ' +
      a.PropertyQuickRefID,
    original_url: detail + a.PropertyQuickRefID,
    file_format: null,
  });
  for (const t of taxes) {
    const key = await entity('tax', t, '_' + t.tax_year);
    await link('property_has_tax', 'property', key);
    await link('tax_has_file', key, 'file');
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["card","report"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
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
