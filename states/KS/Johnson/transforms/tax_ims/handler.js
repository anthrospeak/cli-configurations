// Johnson County AIMS Location Services, subject to the KORA no-solicitation
// certification at https://ims.jocogov.org/locationservices/. Public tabs only.
const url = 'https://ims.jocogov.org/locationservices/ajaxreq.aspx';
const tabs = ['summary', 'detail', 'aprdetail'];
function parcel(s) {
  if (
    typeof s !== 'string' ||
    !/^([A-Z]P[A-Z0-9]{8} ?[A-Z0-9]{4,6}|[A-Z]F\d{6}-\d{4}[A-Z]?)$/.test(s)
  )
    throw Error('Invalid Johnson County tax property ID');
  return s.replace(/^([A-Z]P[A-Z0-9]{8}) ?/, '$1 ');
}
function body(id, tab) {
  return (
    (tab === 'summary' ? '' : 'type=' + tab + '&') +
    'id=' +
    encodeURIComponent(id).replace(/%20/g, '+')
  );
}
// These XML datasets have flat Table records. Retain the unmodified XML,
// including empty fields, and reject repeated keys or unexpected containers.
function tables(xml, name) {
  const parts = xml.split('<' + name + '>');
  if (parts.length !== 2 || parts[1].split('</' + name + '>').length !== 2)
    throw Error('Missing or duplicate ' + name);
  const content = parts[1].split('</' + name + '>')[0];
  const rows = [];
  const rest = content.replace(/<Table>([\s\S]*?)<\/Table>/g, (_, text) => {
    const row = Object.create(null);
    const tail = text.replace(
      /<([\w.-]+)(?:\s*\/>|>([^<]*)<\/\1>)/g,
      (_, key, value) => {
        if (Object.hasOwn(row, key)) throw invalidSourceRecord;
        row[key] = (value ?? '')
          .trim()
          .replace(
            /&(?:apos|amp|gt|lt|quot|#39);/g,
            (x) =>
              ({
                '&apos;': "'",
                '&amp;': '&',
                '&gt;': '>',
                '&lt;': '<',
                '&quot;': '"',
                '&#39;': "'",
              })[x],
          );
        return '';
      },
    );
    if (tail.trim()) throw Error('Unexpected AIMS field structure');
    rows.push(row);
    return '';
  });
  if (rest.trim()) throw Error('Unexpected AIMS table');
  return rows;
}
function single(xml, name) {
  const rows = tables(xml, name);
  if (rows.length !== 1) throw invalidSourceRecord;
  return rows[0];
}
function records(texts, id) {
  const s = single(texts.summary, 'Propinfo'),
    d = single(texts.detail, 'PropDetail'),
    a = single(texts.aprdetail, 'APRDetail');
  if (
    d.Fips !== '20091' ||
    [s.TaxPropertyID, s.GeoPropertyID, d.GeoPropID, d.TaxPropID, d.PropID].some(
      (v) => v !== id,
    ) ||
    !/^\d{19}$/.test(s.KUPN) ||
    [d.GeoKUPN, d.TaxKUPN, d.KUPN, a.KUPN_format?.replace(/[-.]/g, '')].some(
      (v) => v !== s.KUPN,
    ) ||
    !/^R\d+$/.test(s.QuickRefID) ||
    s.QuickRefID !== d.QuickRefID
  )
    throw invalidSourceRecord;
  if (
    s.AddressCount !== '1' ||
    d.AddPtCount !== '1' ||
    s.PropPolyCount !== '1' ||
    d.NumPolys !== '1' ||
    !s.SitAddline1 ||
    s.SitAddline1 !== d.SALine1 ||
    d.SitAddline1 !== d.SALine1 ||
    !s.SitusCity ||
    !s.SitusZipCode ||
    s.SitusZipCode !== d.SitusZipCode2 ||
    (d.Zip && d.Zip !== s.SitusZipCode) ||
    (d.SitusCityTwp && d.SitusCityTwp !== s.SitusCity)
  )
    throw Error('Missing or conflicting single situs');
  if (
    !/^20\d{2}$/.test(a.TaxYear) ||
    d.YearBuilt !== s.YearBuilt ||
    d.LegalDesc !== s.LegalDesc ||
    [d.TotalValue, s.TotalValue].some(
      (v) => Number(v) !== Number(a.currAprValue2),
    ) ||
    [d.AssTotVal, s.AssessedTotalValue].some(
      (v) => Number(v) !== Number(a.currAssessValue2),
    )
  )
    throw Error('Conflicting assessment evidence');
  return { s, d, a };
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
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

function siteAddress(street, cityName, zip, unitField) {
  const a = { street, city: cityName, zip, unit: unitField, state: 'KS' };
  if (!/^(?:660|662)\d\d$/.test(zip) || !clean(cityName))
    throw Error('Missing or inconsistent Kansas situs');
  const line = clean(a.street);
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
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  const site = {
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
    county_name: 'Johnson',
  };

  return site;
}

function amount(s) {
  if (!/^\d+(?:\.\d+)?$/.test(s) || !Number.isFinite(Number(s)))
    throw Error('Invalid parcel amount or area');
  return Number(s);
}
function count(s) {
  const n = amount(s);
  if (!Number.isSafeInteger(n)) throw Error('Invalid integer area or count');
  return n;
}
async function mapPreparedRecord(ctx) {
  const { input, writeRelationship, writeJson, readCapture } = ctx;
  const captures = input.captures.captures;
  if (captures.length !== tabs.length)
    throw invalidSourceRecord;
  const summary = captures.find((c) => c.name === 'summary');
  const id = parcel(
    summary?.request?.body?.match(/^id=(.+)$/)?.[1]?.replace('+', ' '),
  );
  const texts = {};
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (tab) => 'source_http_request_' + tab;
  for (const tab of tabs) {
    const c = captures.find((c) => c.name === tab),
      r = c?.request;
    if (
      !r ||
      r.url !== url ||
      r.method !== 'POST' ||
      r.body !== body(id, tab) ||
      Object.keys(r.multiValueQueryString ?? {}).length ||
      !input.capture_documents?.[tab]
    )
      throw invalidSourceRecord;
    texts[tab] = await readCapture(tab);
    await writeJson(req(tab), r);
    await link(
      'source_http_request_has_source_document',
      req(tab),
      input.capture_documents[tab],
    );
  }
  async function entity(type, fields, source, index = '') {
    const name = type + index;
    await writeJson(name, fields);
    for (const tab of source)
      await link(type + '_has_source_http_request', name, req(tab));
    return name;
  }
  async function child(type, fields, source, index = '') {
    const name = await entity(type, fields, source, index);
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    );
    return name;
  }
  const { s, d, a } = records(texts, id);
  const site = siteAddress(s.SitAddline1, s.SitusCity, s.SitusZipCode, d.SAApt);
  if (
    d.SASubNum ||
    site.street_number !== d.SANum ||
    site.street_name !== clean(d.SAStrName) ||
    site.street_suffix_type !== suffix(clean(d.SAStrType)) ||
    (site.street_pre_directional_text ?? '') !== clean(d.SAPreDir) ||
    (site.street_post_directional_text ?? '') !== clean(d.SASufDir)
  )
    throw invalidSourceRecord;
  const latitude = Number(d.Latitude),
    longitude = Number(d.Longitude);
  if (
    !(
      latitude > 38.73 &&
      latitude < 39.07 &&
      longitude > -95.07 &&
      longitude < -94.6 &&
      Math.abs(latitude - Number(s.Latitude)) < 0.003 &&
      Math.abs(longitude - Number(s.Longitude)) < 0.003
    )
  )
    throw invalidSourceRecord;
  const trs = /^(\d{2})-(\d{2})-(\d{2})$/.exec(d.TRS);
  const loc = {
    latitude,
    longitude,
    lot: /[1-9A-Z]/.test(d.TaxLot ?? '') ? d.TaxLot : null,
    block: /[1-9A-Z]/.test(d.TaxBlock ?? '') ? d.TaxBlock : null,
    township: trs?.[1] ?? null,
    range: trs?.[2] ?? null,
    section: trs?.[3] ?? null,
  };
  // Residential appraisal cards only. No estimated occupancy, room finish,
  // or facts from the owner, billing, school or polling addresses.
  if (
    d.LBCSFunDsc !== 'Single family residence' ||
    d.LBCSStrDsc !== 'Detached SFR unit' ||
    d.DwellUnits !== '1' ||
    a.PropTypeCode !== 'SF' ||
    a.PropType !== 'R' ||
    !d.LegalDesc ||
    d.Legal255On
  )
    throw invalidSourceRecord;
  const year = count(a.TaxYear);
  const fields = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    structure_form: 'SingleFamilyDetached',
    property_legal_description_text: d.LegalDesc,
    number_of_units: 1,
    number_of_units_type: 'One',
    property_structure_built_year: count(d.YearBuilt),
    livable_floor_area: String(count(a.sfla)),
    zoning: d.ZoningCode || null,
    subdivision: d.SbdvName || null,
  };
  if (
    fields.property_structure_built_year < 1800 ||
    fields.property_structure_built_year > year ||
    count(a.sfla) < 1
  )
    throw invalidSourceRecord;
  if (d.LBCSOwnDsc === 'Private-fee simple')
    fields.ownership_estate_type = 'FeeSimple';
  await entity('property', fields, tabs);
  await child('normalized_address', site, ['summary', 'detail']);
  await child('location', loc, ['detail']);
  const file = await child(
    'file',
    {
      name: 'Johnson County AIMS property and appraisal ' + id,
      original_url:
        'https://ims.jocogov.org/locationservices/?id=' +
        encodeURIComponent(id),
      file_format: null,
    },
    tabs,
  );
  const current = {
    tax_year: year,
    property_market_value_amount: amount(a.currAprValue2),
    property_assessed_value_amount: amount(a.currAssessValue2),
    property_land_amount: amount(d.LandValue),
    property_building_amount: amount(d.ImprValue),
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  };
  if (
    current.property_market_value_amount !==
      current.property_land_amount + current.property_building_amount ||
    current.property_assessed_value_amount !==
      amount(d.AssLandVal) + amount(d.AssImprVal)
  )
    throw invalidSourceRecord;
  // The county labels prevAprValue2 / prevAssessValue2 as TaxYear minus one.
  const taxRows = [current];
  if (a.prevAprValue2 || a.prevAssessValue2)
    taxRows.push({
      tax_year: year - 1,
      property_market_value_amount: amount(a.prevAprValue2),
      property_assessed_value_amount: amount(a.prevAssessValue2),
      property_building_amount: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    });
  for (const row of taxRows) {
    const name = await child(
      'tax',
      row,
      row === current ? tabs : ['aprdetail'],
      '_' + row.tax_year,
    );
    await link('tax_has_file', name, file);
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
