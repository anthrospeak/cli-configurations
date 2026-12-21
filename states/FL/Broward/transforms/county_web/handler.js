const endpoint = 'https://web.bcpa.net/bcpaclient/api/v1/PropertySearch/PropertyInfo';
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function amount(x) {
  const v = clean(x);
  if (!v) return undefined;
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) throw Error('Malformed BCPA amount');
  return Number(v.replace(/[$,]/g, ''));
}
function address(line, city, state, zip, county) {
  const missing =
    /\b(?:UNK|NOT ASSIGNED|NOT PROVIDED|UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|CONFIDENTIAL|REDACTED|WITHHELD|VACANT|NONE|NULL|N\/?A|TBD|NOT AVAILABLE|NO ADDRESS|NO SITUS|UNNAMED)\b/i;
  if (
    ![line, city, zip].every((v) => typeof v === 'string' && clean(v) && !missing.test(v)) ||
    !/^[a-z][a-z '-]*$/i.test(clean(city)) ||
    /^(00000|99999)/.test(zip)
  )
    throw Error('Missing or placeholder address');
  const full = clean(line)
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/^(\d+)\s*-\s*(\d+)/, '$1-$2');
  const parts = full.split(' '),
    number = parts.shift();
  const code = clean(zip).match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !/^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(number) ||
    /^0+(?:[A-Z-]|$)/.test(number) ||
    !code ||
    !city
  )
    throw Error('Incomplete address');
  const idx = parts.findIndex((x) => /^(?:UNIT|APT|SUITE|STE|#.*)$/.test(x));
  const unit =
    idx >= 0
      ? parts
          .splice(idx)
          .join(' ')
          .replace(/^(?:UNIT|APT|SUITE|STE|#)\s*/, '')
      : null;
  if (idx >= 0 && !/^[A-Z0-9]+(?:[-/][A-Z0-9]+)*$/.test(unit)) throw invalidSourceRecord;
  const dir = /^(?:N|NW|NE|S|SW|SE|W|E)$/;
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null;
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null;
  const types = {
    STREET: 'St',
    ST: 'St',
    AVENUE: 'Ave',
    AVE: 'Ave',
    DRIVE: 'Dr',
    DR: 'Dr',
    ROAD: 'Rd',
    RD: 'Rd',
    BOULEVARD: 'Blvd',
    BLVD: 'Blvd',
    LANE: 'Ln',
    LN: 'Ln',
    COURT: 'Ct',
    CT: 'Ct',
    WAY: 'Way',
    PL: 'Pl',
    PLACE: 'Pl',
    TER: 'Ter',
    TERRACE: 'Ter',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    TRAIL: 'Trl',
    TRL: 'Trl',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    SQUARE: 'Sq',
    SQ: 'Sq',
  };
  const suffix = parts.length > 1 ? types[parts.at(-1)] : null;
  if (suffix) parts.pop();
  if (
    !parts.length ||
    !/[A-Z1-9]/.test(parts.join(' ')) ||
    (parts.length === 1 && types[parts[0]] && !suffix) ||
    (!suffix && /^\d+$/.test(parts.join(' '))) ||
    parts.some((w) => dir.test(w) || /[#,]/.test(w))
  )
    throw Error('Unresolved address');
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: clean(city).toUpperCase(),
    postal_code: code[1],
    plus_four_postal_code: code[2] || null,
    state_code: state,
    country_code: 'US',
    county_name: county,
  };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  if (captures.length !== 1 || captures[0].name !== 'card') throw invalidSourceRecord;
  const request = captures[0].request;
  const query = request?.multiValueQueryString;
  const data = JSON.parse(await readCapture('card'));
  const p = data?.parcelDetails;
  const id = p?.folioNumber;
  const year = query?.taxYear?.[0];
  const rates = data?.millageRate;
  if (
    typeof id !== 'string' ||
    !/^\d{6}[A-Z0-9]{2}\d{4}$/.test(id) ||
    request?.method !== 'GET' ||
    request.url !== endpoint ||
    typeof year !== 'string' ||
    !/^20\d\d$/.test(year) ||
    Object.keys(query).length !== 4 ||
    !Object.entries({ folioNumber: id, taxYear: year, move: '', use: '' }).every(
      ([key, value]) =>
        Array.isArray(query[key]) && query[key].length === 1 && query[key][0] === value,
    ) ||
    !Array.isArray(rates) ||
    rates.length !== 1 ||
    String(rates[0].year) !== year ||
    !p.legal?.trim()
  )
    throw invalidSourceRecord;
  const yr = Number(year);
  const legal = clean(p.legal).toUpperCase();
  const situs = address(p.situsAddress1, p.situsCity, 'FL', p.situsZipCode, 'Broward');
  // The no-unit field uses the first street number for a range.
  if (clean(p.situsNoUnit)) {
    const base = address(p.situsNoUnit, p.situsCity, 'FL', p.situsZipCode, 'Broward');
    const expected = { ...situs, unit_identifier: null };
    if (base.street_number !== situs.street_number)
      expected.street_number = situs.street_number.split('-')[0];
    if (JSON.stringify(base) !== JSON.stringify(expected)) throw Error('Conflicting situs lines');
  }
  // Only a repeated subject row can corroborate the card. Other rows are
  // nearby properties. A ZIP5 in that grid need not include the extension.
  for (const sale of data.recentSales ?? []) {
    if (sale.folioNumber !== id) continue;
    const tail = clean(sale.propertyAddress)
      .toUpperCase()
      .match(/^(.+),\s*FL\s+(\d{5}(?:-\d{4})?)$/);
    if (!tail || !tail[1].endsWith(' ' + situs.city_name))
      throw invalidSourceRecord;
    const check = address(
      tail[1].slice(0, -situs.city_name.length).trim(),
      situs.city_name,
      'FL',
      tail[2],
      'Broward',
    );
    if (
      Object.keys(situs).some((k) =>
        k === 'plus_four_postal_code' && (!situs[k] || !check[k]) ? false : situs[k] !== check[k],
      )
    )
      throw invalidSourceRecord;
    const slot = [1, 2, 3, 4, 5].find(
      (n) =>
        clean(sale.cin) &&
        clean(p['bookAndPageOrCin' + n]).replace(/\s/g, '') === clean(sale.cin).replace(/\s/g, ''),
    );
    if (
      slot &&
      (clean(p['saleDate' + slot]) !== clean(sale.saleDate) ||
        (clean(sale.type) && clean(sale.type) !== clean(p['deedType' + slot])) ||
        (clean(sale.price) &&
          clean(p['stampAmount' + slot]) &&
          amount(sale.price) !== amount(p['stampAmount' + slot])))
    )
      throw invalidSourceRecord;
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  await writeJson('source_http_request_card', request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request_card',
    input.capture_documents.card,
  );
  async function emit(type, obj, key = type) {
    await writeJson(key, obj);
    await link(type + '_has_source_http_request', key, 'source_http_request_card');
  }
  await emit('normalized_address', situs);
  const code = clean(p.useCode).slice(0, 2);
  const built = amount(p.actualAge),
    effective = amount(p.effectiveAge),
    units = amount(p.units);
  if (
    [built, effective].some((y) => y && (!Number.isInteger(y) || y < 1000 || y > yr)) ||
    (units && !Number.isInteger(units))
  )
    throw Error('Invalid BCPA year or unit count');
  const usage = {
    '01': 'Residential',
    '02': 'Residential',
    '03': 'Residential',
    '04': 'Residential',
    '08': 'Residential',
    11: 'RetailStore',
    16: 'ShoppingCenterCommunity',
    17: 'OfficeBuilding',
    48: 'Warehouse',
  }[code];
  const subdivision = legal.match(/^(.+?) \d+-\d+ [BD]\b/)?.[1];
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type:
      code === '04' && situs.unit_identifier ? 'Unit' : built ? 'Building' : 'LandParcel',
    structure_form: ['03', '08'].includes(code) && units > 10 ? 'MultiFamilyMoreThan10' : undefined,
    property_effective_built_year: effective || undefined,
    total_area: amount(p.bldgTotSqFootage) ? String(amount(p.bldgTotSqFootage)) : undefined,
    area_under_air: amount(p.bldgUnderAirFootage)
      ? String(amount(p.bldgUnderAirFootage))
      : undefined,
    property_usage_type: usage,
    property_structure_built_year: built || undefined,
    build_status: built ? 'Improved' : undefined,
    number_of_units: units || undefined,
    subdivision: / & .*\d+-\d+ [BD]\b/.test(legal) ? undefined : subdivision,
    zoning: clean(p.landCalcZoning) || undefined,
  });
  await link('property_has_address', 'property', 'normalized_address');
  // BCPA folios start with township, range, section.
  await emit('location', {
    township: id.slice(0, 2),
    range: id.slice(2, 4),
    section: id.slice(4, 6),
    block: legal.match(/\bBLK (\w+)/)?.[1] || null,
    lot: legal.match(/\bLOT (\w+)\b/)?.[1] || null,
  });
  await link('property_has_location', 'property', 'location');
  await emit('file', {
    name: 'Broward Property Appraiser record',
    original_url: endpoint + '?folioNumber=' + id + '&taxYear=' + yr + '&move=&use=',
  });
  await link('property_has_file', 'property', 'file');
  await emit('parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');
  const area = clean(p.landCalcFact1).match(/^([\d,]+) SqFt$/i);
  if (area && ![2, 3, 4].some((n) => clean(p['landCalcFact' + n]))) {
    await emit('lot', {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
      lot_area_sqft: amount(area[1]),
    });
    await link('property_has_lot', 'property', 'lot');
  }
  for (const i of [1, 2]) {
    const name = clean(p['ownerName' + i]);
    if (!name || /^(%|C\/O )/.test(name)) continue;
    let type, owner;
    if (/\b(?:LLC|L\.L\.C\.?|CORP|INC|LTD|LP|CO|ASSOCIATION|COMPANY)\.?$/i.test(name)) {
      type = 'company';
      owner = { name, sunbiz_document_number: null };
    } else {
      const person = name.match(/^([A-Z'-]+),\s*([A-Z'-]+)(?: ([A-Z'-]+))?$/);
      if (!person) continue;
      type = 'person';
      owner = {
        first_name: person[2],
        last_name: person[1],
        middle_name: person[3] || null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
    }
    const key = type + '_' + i;
    await emit(type, owner, key);
    await link(type + '_has_property', key, 'property');
    const mail = clean(p.mailingAddress2).match(/^(.+), ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/);
    if (i === 1 && mail && /^\d+ /.test(p.mailingAddress1)) {
      const mailing = address(p.mailingAddress1, mail[1], mail[2], mail[3]);
      await emit('normalized_address', mailing, 'normalized_address_mail');
      await link(type + '_has_mailing_address', key, 'normalized_address_mail');
    }
  }
  // The prior-year fields named assessedLast... contain the annual tax column.
  for (const [offset, suffix] of ['', 'LastYear', 'LastTwoYears'].entries()) {
    const value = (field) => amount(p[field + suffix + 'Value']);
    const tax = {
      tax_year: yr - offset,
      property_building_amount: value('bldg') ?? null,
      property_land_amount: value('land'),
      property_market_value_amount: value('just'),
      property_assessed_value_amount: value('soh'),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (offset) tax.yearly_tax_amount = value('assessed');
    else {
      tax.millage_rate = amount(rates[0].rate);
      tax.property_taxable_value_amount = tax.county_taxable_value_amount = amount(
        p.taxableAmountCounty,
      );
      tax.city_taxable_value_amount = amount(p.taxableAmountMunicipal);
      tax.school_taxable_value_amount = amount(p.taxableAmountSchoolBoard);
      tax.special_district_taxable_value_amount = amount(p.taxableAmountIndependent);
      if (
        tax.county_taxable_value_amount > value('soh') ||
        tax.school_taxable_value_amount > amount(p.sohSbValue)
      )
        throw invalidSourceRecord;
      if (value('soh') >= tax.county_taxable_value_amount)
        tax.property_exemption_amount = value('soh') - tax.county_taxable_value_amount;
    }
    if (
      tax.property_market_value_amount == null &&
      tax.property_assessed_value_amount == null &&
      tax.property_building_amount == null &&
      tax.property_land_amount == null &&
      tax.yearly_tax_amount == null &&
      tax.property_taxable_value_amount == null
    ) {
      if (!offset) throw Error('No current assessment');
      continue;
    }
    const key = 'tax_' + tax.tax_year;
    await emit('tax', tax, key);
    await link('property_has_tax', 'property', key);

    if (!offset) {
      for (const [field, kind, name] of [
        ['County', 'County', 'Broward County'],
        ['SchoolBoard', 'School Board', null],
        ['Municipal', 'Municipal', null],
        ['Independent', 'Independent', null],
      ]) {
        if (amount(p['taxableAmount' + field]) === undefined) continue;
        const jurisdiction = 'tax_jurisdiction_' + field.toLowerCase();
        await emit(
          'tax_jurisdiction',
          { jurisdiction_type: kind, jurisdiction_name: name },
          jurisdiction,
        );
        await link('tax_has_tax_jurisdiction', key, jurisdiction);
        const misc = amount(p.countyMexAmount);
        if (field === 'County' && misc > 0 && misc === tax.property_exemption_amount) {
          await emit('tax_exemption', {
            tax_year: yr,
            exemption_value: misc,
            taxable_value_amount: tax.county_taxable_value_amount,
            exemption_type: null,
          });
          await link('tax_jurisdiction_has_tax_exemption', jurisdiction, 'tax_exemption');
        }
      }
    }
  }
  // Use the subject's numbered history. recentSales is the neighborhood grid.
  const seen = new Set();

  for (let i = 1; i <= 5; i++) {
    const date = clean(p['saleDate' + i]),
      ref = clean(p['bookAndPageOrCin' + i]);
    if (
      !date &&
      !ref &&
      !clean(p['deedType' + i]) &&
      !clean(p['stampAmount' + i]) &&
      !clean(p['saleVerification' + i])
    )
      continue;
    if (ref && !/^\d+(?:\s*\/\s*\d+)?$/.test(ref)) throw Error('Unrecognized deed reference');
    const m = date.match(/^(\d\d)\/(\d\d)\/(\d{4})$/);
    if (!m) throw Error('Missing transfer date');
    const iso = m[3] + '-' + m[1] + '-' + m[2];
    if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
    if (seen.has(ref.replace(/\s/g, '') || iso)) throw Error('Repeated transfer reference');
    const type = clean(p['deedType' + i]),
      verification = clean(p['saleVerification' + i]),
      price = amount(p['stampAmount' + i]);
    const sale = { ownership_transfer_date: iso };
    // Avoid attributing a bundle total or nominal title consideration to this parcel.
    if (price > 0 && !/^Multi /i.test(type) && !/Non-Sale/i.test(verification))
      sale.purchase_price_amount = price;
    const key = 'sales_history_' + i;
    await emit('sales_history', sale, key);
    await link('property_has_sales_history', 'property', key);
    const raw = type.replace(/^Multi /, '');
    const deed_type =
      {
        'Rerecorded Deed Correction': 'Correction Deed',
        'Quit Claim Deed': 'Quitclaim Deed',
        'Personal Representative': 'Personal Representative Deed',
      }[raw] ||
      ([
        'Special Warranty Deed',
        'Warranty Deed',
        'Tax Deed',
        "Trustee's Deed",
        'Quitclaim Deed',
        'Correction Deed',
      ].includes(raw)
        ? raw
        : undefined);
    const record = { deed_type },
      bp = ref.match(/^(\d+)\s*\/\s*(\d+)$/);
    if (bp) {
      record.book = bp[1];
      record.page = bp[2];
    } else if (/^\d+$/.test(ref)) record.instrument_number = ref;
    if (ref || deed_type) {
      await emit('deed', record, 'deed_' + i);
      await link('sales_history_has_deed', key, 'deed_' + i);
      await link('deed_has_file', 'deed_' + i, 'file');
    }

    seen.add(ref.replace(/\s/g, '') || iso);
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
