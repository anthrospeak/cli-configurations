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
const report = origin + 'Proxy/properties/AppraisalCard';
const download = origin + 'Proxy/documents/pdf/';
function cardRequest(text, a) {
  const value = (k) => new RegExp('\\b' + k + ': "([^"]+)"').exec(text)?.[1];
  const form = value('AppraisalCardFormat');
  if (
    !/^\d+$/.test(value('PropertyPropertyNumber')) ||
    value('PropertyQuickRefID') !== a.PropertyQuickRefID ||
    value('PropertyPropertyID') !== a.PropertyNumber ||
    value('propertyValueTaxYear') !== String(roll) ||
    value('CanViewAppraisalCard') !== 'True' ||
    !/^\d+$/.test(form)
  )
    throw Error('Missing linked property record card');
  return (
    'PropertyID=' +
    value('PropertyPropertyNumber') +
    '&TaxYear=' +
    roll +
    '&ReportFormatID=' +
    form
  );
}
function cardUrl(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{10,110}\.pdf$/i.test(name))
    throw Error('Invalid public appraisal PDF name');
  return download + name + '/';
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
  if (!id || caps.length !== 4) throw invalidSourceRecord;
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
  check(2, 'report', report, cardRequest(html, a));
  const pdfName = JSON.parse(text('report'));
  const info = /^PropertyID=(\d+)&TaxYear=(\d+)&ReportFormatID=(\d+)$/.exec(
    caps[2].request.body,
  );
  if (!info || pdfName !== 'AppraisalCard-' + info.slice(1).join('-') + '.pdf')
    throw Error('Conflicting appraisal filename');
  // Elephant canonicalizes the public download URL by dropping the terminal slash.
  check(3, 'card', cardUrl(pdfName).slice(0, -1));
  const pages = ctx.ocr(readCaptureBytes('card'), { engines: true });
  const compact = (v) => clean(v).replace(/[ ,.:]/g, '');
  const readings = Object.values(pages[0] || {}).filter(Boolean);
  const header = compact(
    'Parcel ID: ' +
      a.PropertyNumber +
      ' Quick Ref: ' +
      a.PropertyQuickRefID +
      ' Tax Year: ' +
      roll,
  );
  const locationText = compact(a.SitusAddress);
  if (!readings.some((v) => compact(v).includes(header)))
    throw Error('Wrong property card or roll year');
  for (const v of readings) {
    const ref = /Quick Ref:\s*(R\d+)\b/i.exec(v)?.[1];
    const map = /Map\s*\/\s*Routin[ag]:\s*(\d{6})\b/i.exec(v)?.[1];
    if ((ref && ref !== a.PropertyQuickRefID) || (map && map !== id))
      throw invalidSourceRecord;
  }
  const situsReadings = readings
    .map(
      (v) =>
        /PROPERTY SITUS ADDRESS\s+([\s\S]{1,160}?)\s+LAND BASED CLASSIFICATION/i.exec(
          v,
        )?.[1],
    )
    .filter(Boolean);
  if (
    !situsReadings.length ||
    situsReadings.some((v) => compact(v) !== locationText)
  )
    throw Error('Unconfirmed property card address or unit');
  function readField(re) {
    const values = [
      ...new Set(readings.map((v) => re.exec(v)?.[1]).filter(Boolean)),
    ];
    if (values.length > 1) throw Error('Conflicting card text');
    return values[0];
  }
  const units = readField(/Livin[ag] Units:\s*([1-9]\d*)\b/i);
  if (units) {
    property.number_of_units = +units;
    if (+units <= 4)
      property.number_of_units_type = ['One', 'Two', 'Three', 'Four'][
        +units - 1
      ];
  }
  const zone = readField(/Zonin[ag]:\s*([A-Z0-9()\/-]+)\s+Utilities:/);
  if (zone) property.zoning = zone;
  if (readings.some((v) => /Ownership:\s*1100 Private-fee simple\b/i.test(v)))
    property.ownership_estate_type = 'FeeSimple';
  baseSources.push('card');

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
  }
  await add('parcel', { parcel_identifier: id }, '', ['search', 'detail']);
  await add(
    'file',
    {
      name: 'Wyandotte County property record card ' + a.PropertyQuickRefID,
      original_url: caps[3].request.url,
      file_format: 'pdf',
    },
    '_card',
    ['card', 'report'],
  );
  const lotText = clean(
    $('[id$="_tblLotInformation"] td')
      .toArray()
      .map((c) => $(c).text())
      .join(' '),
  );
  const lotNumber = (key) => {
    const v = new RegExp(key + ': *([0-9,.]+)').exec(lotText)?.[1];
    return v && +v.replaceAll(',', '') > 0 ? +v.replaceAll(',', '') : null;
  };
  const lot = {
    lot_type: null,
    lot_length_feet: null,
    lot_width_feet: null,
    lot_area_sqft: null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
  };
  lot.lot_area_sqft = lotNumber('MAPPED SQFT');
  lot.lot_size_acre = lotNumber('MAPPED ACRES');
  const frontage = lotNumber('FRONTAGE'),
    depth = lotNumber('LEFT');
  if (Number.isInteger(frontage)) lot.lot_length_feet = frontage;
  if (Number.isInteger(depth) && depth === lotNumber('RIGHT'))
    lot.lot_width_feet = depth;
  if (Object.values(lot).some((v) => v != null)) await add('lot', lot);
  const utility = {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  };
  const utilities = readings
    .map((v) => /Utilities: *([^\n]+)/.exec(v)?.[1] || '')
    .join(' ');
  if (/Public Water - 3/.test(utilities)) utility.water_source_type = 'Public';
  if (/Septic - 6/.test(utilities)) utility.sewer_type = 'Septic';
  if (/Gas - 7/.test(utilities))
    utility.public_utility_type = 'NaturalGasAvailable';
  if (/All Underground - 2/.test(utilities))
    utility.public_utility_type = 'UndergroundUtilities';
  if (building) {
    const d = building.details,
      comp = building.components;
    const has = (name) => comp.some((x) => x.name === name);
    const s = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    };
    if (d['ARCH STYLE'] === 'RANCH') s.architectural_style_type = 'Ranch';
    if (d['LBCS STRUCTURE'] === 'DETACHED SFR UNIT')
      s.attachment_type = 'Detached';
    if (
      d['RESIDENCE TYPE'] === 'TOWN HOUSE' &&
      d['LBCS STRUCTURE'] === 'SINGLE UNIT IN FOURPLEX'
    )
      s.attachment_type = 'Attached';
    s.number_of_stories =
      {
        'ONE STORY': 1,
        'TWO STORY': 2,
        'TWO STORY END UNIT': 2,
        '1 1/2 STORY FINISHED': 1.5,
        'THREE STORY': 3,
      }[d.STYLE] ?? null;
    s.foundation_type =
      {
        'WALKOUT - 6': 'Basement with Walkout',
        'FULL - 4': 'Full Basement',
        'PARTIAL - 3': 'Partial Basement',
        'CRAWL - 2': 'Crawl Space',
        'SLAB - 1': 'Slab on Grade',
      }[d['BASEMENT TYPE']] ?? null;
    if (d.FOUNDATION === 'STONE - 4') s.foundation_material = 'Stone';
    if (has('COMPOSITION SHINGLE')) s.roof_material_type = 'Composition';
    const wall = {
      'FRAME, SIDING, VINYL': 'Vinyl Siding',
      'FRAME, SIDING, WOOD': 'Wood Siding',
      'FRAME, SIDING, METAL': 'Metal Siding',
      'FRAME, STUCCO': 'Stucco',
      'VENEER, BRICK': 'Brick',
    };
    for (const c of comp) {
      if (!Object.hasOwn(wall, c.name)) continue;
      if (c.percent > 50) s.exterior_wall_material_primary = wall[c.name];
      // A minority wall share does not establish decorative trim or accents.
    }
    if (has('HEAT PUMP')) utility.heating_system_type = 'HeatPump';
    await add('structure', s);
    // Only a separately itemized garage finish covering the entire attached
    // garage supports a finished layout. Room counts alone cannot do so.
    const garage = comp.filter((c) => c.name === 'ATTACHED GARAGE'),
      finish = comp.filter((c) => c.name === 'GARAGE FINISH, ATTACHED');
    if (
      garage.length === 1 &&
      finish.length === 1 &&
      garage[0].units === finish[0].units &&
      /^[1-9][\d,]*$/.test(garage[0].units)
    ) {
      const layout = {
        space_type: null,
        space_type_index: null,
        flooring_material_type: null,
        size_square_feet: null,
        has_windows: null,
        window_design_type: null,
        window_material_type: null,
        window_treatment_type: null,
        is_finished: null,
        furnished: null,
        paint_condition: null,
        flooring_wear: null,
        clutter_level: null,
        visible_damage: null,
        countertop_material: null,
        cabinet_style: null,
        fixture_finish_quality: null,
        design_style: null,
        natural_light_quality: null,
        decor_elements: null,
        pool_type: null,
        pool_equipment: null,
        spa_type: null,
        safety_features: null,
        view_type: null,
        lighting_features: null,
        condition_issues: null,
        is_exterior: null,
        pool_condition: null,
        pool_surface_type: null,
        pool_water_quality: null,
      };
      Object.assign(layout, {
        space_type: 'Attached Garage',
        space_type_index: '1',
        is_exterior: false,
        is_finished: true,
        size_square_feet: +garage[0].units.replaceAll(',', ''),
      });
      await add('layout', layout);
      await link('layout_has_structure', 'layout', 'structure');
    }
  }
  if (Object.values(utility).some((v) => v != null))
    await add('utility', utility, '', ['detail', 'card']);
  // Use explicit full names only. A shared surname on a joint label
  // does not establish how to split the second name.
  const owners = JSON.parse(text('search')).ResultList;
  const title = (v) =>
    v.toLowerCase().replace(/(^|[-' ])[a-z]/g, (m) => m.toUpperCase());
  const names = owners.flatMap((o) => clean(o.OwnerName).split(/ & /));
  const lines = $('[id$="_tdOIMailingAddress"]')
    .text()
    .trim()
    .split(/\r?\n/)
    .map(clean);
  let mailing;
  if (
    owners.length === 1 &&
    field('OIOwnerName') === clean(owners[0].OwnerName) &&
    lines.length === 2
  ) {
    // Only unambiguous local two-line mail. Never use this to fill any property fields.
    try {
      mailing = site(lines.join(', '));
    } catch {
      /* leave unstructured mail in the capture */
    }
  }
  let mailKey;
  for (const [i, name] of names.entries()) {
    const m =
      /^([A-Z]+(?:['-][A-Z]+)*), ([A-Z]+)(?: ([A-Z]+\.?(?: [A-Z]+)*))?$/.exec(
        name,
      );
    if (
      !m ||
      /\b(?:LLC|INC|TRUST|TRUSTEE|ET AL|ESTATE|JR|SR|III|II)\b/.test(name)
    )
      continue;
    const person = await entity(
      'person',
      {
        last_name: title(m[1]),
        first_name: title(m[2]),
        middle_name: m[3] ? title(m[3]) : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      '_' + i,
      ['search'],
    );
    await link('person_has_property', person, 'property');
    if (mailing) {
      if (!mailKey)
        mailKey =
          JSON.stringify(siteAddress) === JSON.stringify(mailing)
            ? 'normalized_address'
            : await entity('normalized_address', mailing, '_mailing');
      await link('person_has_mailing_address', person, mailKey);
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
