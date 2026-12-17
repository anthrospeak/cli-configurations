import * as cheerio from 'cheerio';
const service = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
function situs(p) {
  const zip = p.SITUS_ZIP?.match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !p.SITUS_ADDR_NBR ||
    !p.SITUS_STR_NAME ||
    !zip ||
    p.SITUS_STATE !== 'CO' ||
    p.SITUS_CITY !== 'DENVER' ||
    p.SITUS_ADDRESS_LINE2 ||
    (p.SITUS_UNIT_TYPE && !p.SITUS_UNIT_IDENT)
  )
    throw Error('Incomplete Denver situs');
  const street = [
    p.SITUS_ADDR_NBR,
    p.SITUS_ADDR_NBR_SUFFIX,
    p.SITUS_STR_NAME_PRE_MOD,
    p.SITUS_STR_NAME_PRE_DIR,
    p.SITUS_STR_NAME_PRE_TYPE,
    p.SITUS_STR_NAME,
    p.SITUS_STR_NAME_POST_TYPE,
    p.SITUS_STR_NAME_POST_DIR,
    p.SITUS_STR_NAME_POST_MOD,
    p.SITUS_UNIT_TYPE,
    p.SITUS_UNIT_IDENT,
  ]
    .filter(Boolean)
    .join(' ');
  if (street !== p.SITUS_ADDRESS_LINE1?.trim().replace(/\s+/g, ' '))
    throw Error('Inconsistent parcel address components');
  const suffix = p.SITUS_STR_NAME_POST_TYPE;
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Denver',
    city_name: p.SITUS_CITY,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    street_number: [p.SITUS_ADDR_NBR, p.SITUS_ADDR_NBR_SUFFIX].filter(Boolean).join(' '),
    street_name: [
      p.SITUS_STR_NAME_PRE_MOD,
      p.SITUS_STR_NAME_PRE_TYPE,
      p.SITUS_STR_NAME,
      p.SITUS_STR_NAME_POST_MOD,
    ]
      .filter(Boolean)
      .join(' '),
    street_pre_directional_text: p.SITUS_STR_NAME_PRE_DIR || null,
    street_post_directional_text: p.SITUS_STR_NAME_POST_DIR || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: p.SITUS_UNIT_IDENT || null,
    route_number: null,
  };
}

// Denver indexes plats with the subdivision either before or after the lot and block.
function plat(text) {
  const value = text?.trim().toUpperCase().replace(/\s+/g, ' ') || '';
  const first = value.match(/^L\s*(\d+(?: & \d+)*) BLK\s*(\d+) (.+)$/);
  const last = value.match(/^(.+) (?:B|BLK)\s*(\d+) L\s*(\d+(?: & \d+)*)$/);
  if (!first && !last) return null;
  return first
    ? { lot: first[1], block: first[2], subdivision: first[3] }
    : { lot: last[3], block: last[2], subdivision: last[1] };
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  function request(key) {
    const matches = captures.filter((c) => c.name === key);
    if (matches.length !== 1) throw Error('Missing or duplicate capture ' + key);
    return matches[0].request;
  }
  async function table(key, path, where) {
    const req = request(key);
    if (
      req.method !== 'GET' ||
      req.url !== service + path + '/query' ||
      (where && req.multiValueQueryString?.where?.[0] !== where)
    )
      throw Error('Unexpected query for ' + key);
    const result = JSON.parse(await readCapture(key));
    if (result.error || result.exceededTransferLimit || !Array.isArray(result.features))
      throw Error('Incomplete ' + key);
    return result;
  }
  const parcelPath = 'ODC_PROP_PARCELS_A/FeatureServer/245';
  const layer = await table('parcel', parcelPath);
  const feature = layer.features[0];
  const p = feature?.attributes;
  const id = p?.SCHEDNUM;
  if (
    layer.features.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{13}$/.test(id) ||
    request('parcel').multiValueQueryString.where[0] !== "SCHEDNUM='" + id + "'" ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    )
  )
    throw Error('Schedule mismatch');
  const address = situs(p);
  const legal = plat(p.LEGAL_DESC);
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to + '_' + type });
  }
  for (const { name, request } of captures)
    await writeJson('source_http_request_' + name.replace(/-/g, '_'), request);
  async function emit(type, name, entity, ...keys) {
    await writeJson(name, entity);
    for (const key of keys)
      await link(
        type + '_has_source_http_request',
        name,
        'source_http_request_' + key.replace(/-/g, '_'),
      );
  }
  await emit('normalized_address', 'normalized_address', address, 'parcel');
  // A trustee file identifies the evidence, never the loan itself.
  async function page(prefix, method) {
    const selected = captures.filter((c) => c.name.startsWith(prefix + '-'));
    if (
      selected.length !== 1 ||
      selected[0].request.method !== method ||
      selected[0].request.url !== 'https://denvergov.org/foreclosuresearch/foreclosure'
    )
      throw Error('Unexpected trustee capture');
    const key = selected[0].name;
    const $ = cheerio.load(await readCapture(key));
    const file = $('#pnlDetails p')
      .first()
      .text()
      .trim()
      .match(/^Public Trustee Number: (\d{4}-\d{6})$/)?.[1];
    if (!file) throw Error('Missing trustee file');
    function section(title) {
      const block = $('h2')
        .filter((_, el) => $(el).text().trim() === title)
        .next('dl');
      if (block.length !== 1) throw Error('Missing or ambiguous ' + title);
      const row = {};
      block.find('dt').each((_, el) => {
        const label = $(el).text().trim();
        if (Object.prototype.hasOwnProperty.call(row, label))
          throw Error('Duplicate trustee field');
        row[label] = $(el).next('dd').text().trim();
      });
      return row;
    }
    return { key, file, section };
  }
  const site = await page('property', 'GET');
  const basics = await page('deed', 'POST');
  const deed = basics.section('Deed of Trust');
  const reception = deed['Reception #'];
  if (
    site.file !== basics.file ||
    site.key !== 'property-' + site.file ||
    !/^\d{8,12}$/.test(reception) ||
    basics.key !== 'deed-' + reception
  )
    throw Error('Trustee or instrument mismatch');
  const collateral = site.section('Property');
  const description = collateral['Legal Description'].toUpperCase().replace(/\s+/g, ' ').trim();
  const platted = description.match(
    /^LOTS? (\d+(?: AND \d+)*), BLOCK (\d+), (.+?), CITY AND COUNTY OF DENVER, STATE OF COLORADO\.?(?: (?:APN #|PARCEL ID NUMBER): ([\d-]+))?$/,
  );
  const normalize = (name) =>
    name
      .replace(/[.,#]/g, ' ')
      .replace(/\bFILING\b/g, 'FLG')
      .replace(/\bADDITION\b/g, 'ADD')
      .replace(/\bFIRST\b/g, '1ST')
      .replace(/\bNO\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  if (
    !platted ||
    !legal ||
    platted[1].replace(/ AND /g, ' & ') !== legal.lot ||
    platted[2] !== legal.block ||
    normalize(platted[3]) !== normalize(legal.subdivision) ||
    (platted[4] && platted[4].replace(/-/g, '') !== id)
  )
    throw Error('Different or unsupported Denver legal description');
  const location = collateral.Address.toUpperCase().match(
    /^([^\r\n]+)[\r\n]+\s*DENVER,\s*CO\s+(\d{5})(?:-(\d{4}))?$/,
  );
  const tokens = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    STREET: 'ST',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    COURT: 'CT',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    CIRCLE: 'CIR',
    LANE: 'LN',
    ROAD: 'RD',
    PARKWAY: 'PKWY',
  };
  const street = location?.[1]
    .trim()
    .replace(/\./g, '')
    .split(/\s+/)
    .map((s) => tokens[s] || s)
    .join(' ');
  const parts = [
    address.street_number,
    address.street_name,
    p.SITUS_STR_NAME_POST_TYPE,
    address.street_post_directional_text,
  ];
  const short = parts.filter(Boolean).join(' ');
  parts.splice(1, 0, address.street_pre_directional_text);
  const full = parts.filter(Boolean).join(' ');
  // The assessor supplies the N prefix on some streets the trustee lists without it.
  if (
    !location ||
    address.unit_identifier ||
    full !== p.SITUS_ADDRESS_LINE1 ||
    (street !== full && (address.street_pre_directional_text !== 'N' || street !== short)) ||
    location[2] !== address.postal_code ||
    (location[3] && location[3] !== address.plus_four_postal_code)
  )
    throw Error('Collateral street, unit or ZIP mismatch');
  const m = deed['Recorded Date']?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) throw Error('Missing deed recording date');
  const recorded = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
  const terms = basics.section('Loan Information');
  const original = terms['Original Principal Balance'];
  if (!/^\$[\d,]+\.\d{2}$/.test(original)) throw Error('Missing original principal');
  const rate = terms['Interest Rate']?.match(/^(\d+(?:\.\d+)?)%$/);
  const beneficiary = terms['Grantee (Original Beneficiary)'].replace(/\s+/g, ' ');
  const nominee = beneficiary.match(
    /^(Mortgage Electronic Registration Systems,? Inc\.?).*?\bas nominee for (.+?)(?:,?\s+its successors and assigns)?$/i,
  );
  const institution = /\b(?:LLC|BANK|INC|CORPORATION|ASSOCIATION|CREDIT UNION|AUTHORITY)\b/i;
  const lender = nominee?.[2] || (institution.test(beneficiary) ? beneficiary : null);
  const holder = terms['Current Holder'];
  const borrowers = terms['Grantor (Borrower)']?.trim();
  const names =
    borrowers && !/[,;/]|\b(ET AL|LLC|TRUST)\b/i.test(borrowers)
      ? borrowers.split(/\s+(?:and|&)\s+/i)
      : [];
  const loan = {
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_amount: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    lender_name: null,
    mortgage_type: null,
    note_amount: null,
    note_date: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    recording_date: null,
    loan_identifier: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  };
  Object.assign(loan, {
    loan_identifier: '08031:' + reception,
    recording_date: recorded,
    loan_amount: Number(original.replace(/[$,]/g, '')),
    borrower_count: names.length || null,
    lender_name: lender,
    note_rate_percent: rate && Number(rate[1]) <= 100 ? Number(rate[1]) : null,
    interest_rate_type: ['Fixed', 'Adjustable'].includes(terms['Interest Type'])
      ? terms['Interest Type']
      : null,
    mortgage_type:
      {
        FHA: 'Fha',
        VA: 'Va',
        CONVENTIONAL: 'Conventional',
        'CONVENTIONAL RESIDENTIAL': 'Conventional',
        USDA: 'UsdaRuralDevelopment',
      }[terms.Type?.toUpperCase()] || null,
  });
  await emit('loan', 'loan', loan, basics.key, site.key);
  await emit(
    'deed',
    'deed',
    { deed_type: 'Deed of Trust', instrument_number: reception },
    basics.key,
  );
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcel', site.key);
  await link('parcel_has_loan', 'parcel', 'loan');
  await link('loan_has_deed', 'loan', 'deed');
  await link('loan_has_address', 'loan', 'normalized_address');
  const companies = new Set([nominee?.[1], lender, holder].filter((v) => v && institution.test(v)));
  let i = 0;
  for (const name of companies) {
    const key = 'company_' + ++i;
    await emit('company', key, { name, sunbiz_document_number: null }, basics.key);
    await link('company_has_loan', key, 'loan');
  }
  // Use surname-first owner text to resolve compound surnames only for
  // people explicitly named as borrowers in the Loan Information section.
  const owners = site
    .section('Current Owner')
    .Name.toUpperCase()
    .split(',')
    .map((s) => s.trim());
  for (const [i, name] of names.entries()) {
    const words = name.toUpperCase().replace(/\./g, '').split(/\s+/);
    const suffix = /^(II|III|IV)$/.test(words.at(-1)) ? words.pop() : null;
    if (
      words.length < 2 ||
      !words.every((w) => /^[A-Z]+$/.test(w)) ||
      /^(JR|SR)$/.test(words.at(-1))
    )
      continue;
    let split = words.length - 1;
    let confirmed = false;
    for (let j = 1; j < words.length; j++) {
      const surname = words.slice(j).join(' ');
      if (
        owners.some(
          (owner, index) =>
            owner === surname &&
            owners[index + 1] === words[0] &&
            (!words.slice(1, j).length || owners[index + 2] === words.slice(1, j).join(' ')),
        )
      ) {
        split = j;
        confirmed = true;
        break;
      }
    }
    if (words.length > 3 && !confirmed) continue;
    const title = (w) => w[0] + w.slice(1).toLowerCase();
    const person = {
      first_name: title(words[0]),
      last_name: words.slice(split).map(title).join(' '),
      middle_name: words.slice(1, split).map(title).join(' ') || null,
      suffix_name: suffix,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    };
    const key = 'person_' + (i + 1);
    await emit('person', key, person, basics.key, ...(confirmed ? [site.key] : []));
    await link('person_has_loan', key, 'loan');
  }
}
