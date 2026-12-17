import * as cheerio from 'cheerio';

// Resolve columns by the recorder grid's field keys instead of display order.
function records($) {
  const fields = [];
  $('th[data-ig]').each((_, th) => {
    const m = $(th)
      .attr('data-ig')
      .match(/:idx:(\d+):key:([^:]+):/);
    if (m) fields[Number(m[1])] = m[2];
  });
  const docs = new Map();
  $('tbody[data-ig$=":mkr:rows"] > tr').each((_, row) => {
    const values = {};
    $(row)
      .children('td')
      .each((i, cell) => {
        values[fields[i]] = $(cell).text().trim();
      });
    if (values.DOCUMENT_TYPE_DESC !== 'DEED OF TRUST')
      throw Error('Unexpected recorder document type');
    const id = values.INSTRUMENT_NUMBER;
    const date = values.DATE_RECEIVED?.match(/^(\d\d)\/(\d\d)\/(\d{4})$/);
    if (!/^\d{9}$/.test(id) || !date) throw Error('Missing recording number or date');
    const iso = date[3] + '-' + date[1] + '-' + date[2];
    const grantors = /^[1-9]\d*$/.test(values.NO_GRANTORS) ? Number(values.NO_GRANTORS) : null;
    if (docs.has(id) && (docs.get(id).recorded !== iso || docs.get(id).grantors !== grantors))
      throw Error('Conflicting recording information');
    docs.set(id, { recorded: iso, grantors, indexed: values.GRANTOR?.replace(/\s*\(\+\)$/, '') });
  });
  if (!docs.size) throw Error('No deed of trust in recorder grid');
  return docs;
}

function tab($, title) {
  const dl = $('h2')
    .filter((_, el) => $(el).text().trim() === title)
    .next('dl');
  if (dl.length !== 1) throw Error('Expected one trustee section: ' + title);
  const result = {};
  dl.find('dt').each((_, dt) => {
    const key = $(dt).text().trim();
    if (key in result) throw Error('Duplicate trustee field');
    result[key] = $(dt).next('dd').text().trim();
  });
  return result;
}

// Compare the complete lot/tract, block, subdivision and filing before the
// trailing city or county. Unsupported descriptions fail closed.
function plat(text) {
  return text
    .toUpperCase()
    .split(/,\s*(?:IN THE (?:CITY|ITY) OF |COUNTY OF EL PASO|EL PASO COUNTY)/)[0]
    .replace(/[,\.]/g, ' ')
    .replace(/\bIN\b/g, ' ')
    .replace(/\bBLOCK\b/g, 'BLK')
    .replace(/\bSUBDIVISION\b/g, 'SUB')
    .replace(/\bFILING\b/g, 'FIL')
    .replace(/\b(?:NUMBER|NO)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ (?:COLO SPGS|FOUNTAIN)$/, '');
}

// Require an independent, surname-first rendering to disambiguate compound
// surnames. An assessor owner alone does not establish a borrower.
function confirmedPerson(name, indexed, owners) {
  const normalize = (text) => text?.trim().toUpperCase().replace(/\./g, '').replace(/\s+/g, ' ');
  const parts = normalize(name).split(' ');
  if (
    parts.length < 2 ||
    !parts.every((p) => /^[A-Z]+$/.test(p)) ||
    parts.some((p) => /^(?:INC|LLC|LTD|TRUST|JR|SR|II|III|IV)$/.test(p))
  )
    return null;
  const title = (part) => part.slice(0, 1) + part.slice(1).toLowerCase();
  for (let i = 1; i < parts.length; i++) {
    const surname = parts.slice(i);
    const reverse = surname.concat(parts.slice(0, i)).join(' ');
    const recorder = normalize(indexed) === reverse;
    const assessor = owners.some((v) => typeof v === 'string' && normalize(v) === reverse);
    if (!recorder && !assessor) continue;
    return {
      recorder,
      assessor,
      person: {
        first_name: title(parts[0]),
        middle_name: parts.slice(1, i).map(title).join(' ') || null,
        last_name: surname.map(title).join(' '),
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    };
  }
  return null;
}

function normalize(value) {
  const suffixes = {
    DRIVE: 'DR',
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    COURT: 'CT',
    LANE: 'LN',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
  };
  return value
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .replace(/ (?:APT|UNIT|SUITE|STE|#)\s*([A-Z0-9-]+)$/, ' #$1')
    .replace(/ ([A-Z]+)(?= #|$)/, (word, key) => ' ' + (suffixes[key] || key));
}

function sameStreet(p, street) {
  return (
    Object.prototype.hasOwnProperty.call(p, 'AddressSuite') &&
    p.AddressLow === p.AddressHigh &&
    p.StreetState === 'CO' &&
    p.EPC_BOCC_DistrictNum > 0 &&
    /^\d{10}$/.test(p.parcel) &&
    p.StreetName &&
    normalize(
      [
        p.AddressLow,
        p.StreetDir,
        p.StreetName,
        p.StreetType,
        p.AddressSuite?.trim() ? '#' + p.AddressSuite.trim() : '',
      ]
        .filter(Boolean)
        .join(' '),
    ) === street
  );
}

function calendar(value) {
  const m = value?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) throw Error('Missing deed or notice date');
  const iso = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-');
  if (new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso)
    throw Error('Invalid deed or notice date');
  return iso;
}

async function collateral(input, readCapture) {
  const captures = input.captures.captures;
  const request = (name) => {
    const found = captures.filter((c) => c.name === name);
    if (found.length !== 1) throw Error('Missing or duplicate capture ' + name);
    return found[0].request;
  };
  for (const name of ['trustee-property', 'trustee-basics']) {
    if (request(name).url !== 'https://elpasopublictrustee.com/GTSSearch/foreclosure')
      throw Error('Unexpected trustee source');
  }
  const property = cheerio.load(await readCapture('trustee-property'));
  const basics = cheerio.load(await readCapture('trustee-basics'));
  const file = ($) =>
    $('#pnlDetails p')
      .first()
      .text()
      .trim()
      .match(/^Public Trustee Number: (EPC\d{9})$/)?.[1];
  if (!file(property) || file(property) !== file(basics)) throw Error('Trustee file mismatch');
  const deed = tab(basics, 'Deed of Trust');
  const id = deed['Reception #'];
  const recorded = calendar(deed['Recorded Date']);
  const notice = tab(basics, 'Basics');
  if (
    !/^\d{9}$/.test(id) ||
    id === notice['NED Reception #'] ||
    id === notice['NED ReRecorded Reception #'] ||
    recorded > calendar(notice['NED Recorded Date']) ||
    (deed.Date && calendar(deed.Date) > recorded)
  )
    throw Error('Invalid original deed of trust');

  // Older prepares can be replayed only with a complete trustee and card
  // pair. A recorder index alone does not establish a property address.
  const recorder = captures.some((c) => c.name === 'instrument');
  if (captures.length !== 4) throw Error('Incomplete or unexpected loan evidence');
  let grantors, indexed;
  if (recorder) {
    if (
      request('instrument').url !==
      'https://publicrecordsearch.elpasoco.com/RealEstate/SearchResults.aspx'
    )
      throw Error('Unexpected recorder source');
    const docs = records(cheerio.load(await readCapture('instrument')));
    if (docs.size !== 1 || docs.get(id)?.recorded !== recorded)
      throw Error('Trustee and recorder disagree');
    ({ grantors, indexed } = docs.get(id));
  }
  const selector = input.captures.request_identifier;
  if (selector != null && selector !== (recorder ? id : file(basics)))
    throw Error('Trustee or instrument selection mismatch');
  const card = JSON.parse(await readCapture('card'));
  const parcel = card.id;
  const header = card.parcel.header;
  const details = card.parcel.sections[0][0][0];
  if (
    !card.active ||
    !/^\d{10}$/.test(parcel) ||
    header.par !== parcel ||
    details.id !== parcel ||
    (input.parcel && input.parcel.parcel_identifier !== parcel) ||
    request('card').url !== 'https://property.spatialest.com/co/elpaso/api/v1/recordcard/' + parcel
  )
    throw Error('Assessor schedule mismatch');
  const site = tab(property, 'Property');
  const legal = site['Legal Description'];
  const numbers = Array.from(
    legal.matchAll(/\b(?:PARCEL ID(?: NUMBER)?|APN|SCHEDULE (?:NO|NUMBER))\s*#?\s*:?\s*([\d-]*)/gi),
  );
  if (
    numbers.some((m) => m[1].replace(/-/g, '') !== parcel) ||
    !/^(LOT|TRACT) \w+\b/i.test(legal) ||
    plat(legal) !== plat(details.legalText)
  )
    throw Error('Different legal description');
  const address = site.Address.toUpperCase().match(
    /^([^\r\n]+)\s*[\r\n]+(.+?),\s*CO (\d{5})(?:-(\d{4}))?$/,
  );
  const siteAddress = situs(card);
  const street = address && normalize(address[1]);
  const formatted = [
    siteAddress.street_number,
    siteAddress.street_pre_directional_text,
    siteAddress.street_name,
    siteAddress.street_suffix_type,
    siteAddress.street_post_directional_text,
    siteAddress.unit_identifier && '#' + siteAddress.unit_identifier,
  ]
    .filter(Boolean)
    .join(' ');
  if (!street || street !== formatted.toUpperCase())
    throw Error('Trustee address does not match assessor situs');
  if (!recorder) {
    const query = request('street-search');
    const data = JSON.parse(await readCapture('street-search'));
    if (
      query.url !==
        'https://maps.pprbd.org/server/rest/services/Permits_Full_B_WM/MapServer/0/query' ||
      query.multiValueQueryString.where.join() !== 'AddressLow=' + siteAddress.street_number ||
      data.error ||
      data.exceededTransferLimit ||
      !Array.isArray(data.features)
    )
      throw Error('Missing or invalid street search');
    const ids = new Set(
      data.features
        .map((f) => f.attributes)
        .filter((p) => sameStreet(p, street))
        .map((p) => p.parcel),
    );
    if (ids.size !== 1 || !ids.has(parcel)) throw Error('Ambiguous or conflicting street schedule');
  }
  const terms = tab(basics, 'Loan Information');
  // Use the explicit borrower field. Check the recorder count when available.
  const parties = terms['Grantor (Borrower)']?.trim();
  const names =
    parties && !/[,;\/]|\b(?:TRUST|ET AL|LLC)\b/i.test(parties)
      ? parties.split(/\s+(?:and|&)\s+/i)
      : [];
  const borrowers = !recorder || names.length === grantors ? names : [];
  const owners = Array.isArray(details.owners_list)
    ? details.owners_list
    : details.owners_list?.trim().startsWith('[')
      ? JSON.parse(details.owners_list)
      : [];
  const people = borrowers.map((name) => confirmedPerson(name, indexed, owners)).filter(Boolean);
  const rate = terms['Interest Rate']?.trim().match(/^(\d+(?:\.\d+)?)\s*%$/);
  // Preserve the original lender designation, excluding the nominee and boilerplate.
  const beneficiary = terms['Grantee (Original Beneficiary)']?.replace(/\s+/g, ' ');
  const holder = terms['Current Holder']?.trim();
  const nominee = beneficiary?.match(
    /^(Mortgage Electronic Registration Systems,? Inc\.?)(?=[, ]).*\bas nominee for /i,
  )?.[1];
  const lender = beneficiary?.match(
    /\bas nominee for (.+?)(?:,? its successors and assigns)?\.?$/i,
  )?.[1];
  const companies = [holder, nominee].filter((name) =>
    /\b(?:LLC|INC|CORPORATION|BANK|CREDIT UNION|ASSOCIATION)\b/i.test(name),
  );
  // Multiple named original institutions cannot be represented as one lender.
  // The schema also permits the explicitly identified current holder.
  const lenderName =
    lender && !/\bLLC, .*\bLLC\b/i.test(lender) ? lender : companies.find((v) => v === holder);
  const principal = terms['Original Principal Balance'];
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(principal))
    throw Error('Missing original principal');
  return {
    id,
    recorded,
    recorder,
    parcel,
    people,
    companies,
    // The trustee's mailing ZIP can differ from the permit ZIP. The verified
    // assessor situs is the common address across all parcel data groups.
    address: siteAddress,
    loan: {
      borrower_count: people.length && people.length === borrowers.length ? people.length : null,
      lender_name: lenderName || null,
      note_rate_percent: rate && Number(rate[1]) <= 100 ? Number(rate[1]) : null,
      loan_amount: Number(principal.replace(/[$,]/g, '')),
      mortgage_type:
        {
          VA: 'Va',
          FHA: 'Fha',
          CONVENTIONAL: 'Conventional',
          'CONVENTIONAL RESIDENTIAL': 'Conventional',
        }[terms.Type.toUpperCase()] ?? null,
      interest_rate_type: ['Fixed', 'Adjustable'].includes(terms['Interest Type'])
        ? terms['Interest Type']
        : null,
    },
  };
}

function situs(card) {
  // The assessor's "adr" field can be a mailing address. Use the situs header only.
  const header = card.parcel.header.header_address;
  const addresses = Array.isArray(header)
    ? header
    : header?.trim().startsWith('[')
      ? JSON.parse(header)
      : [header || ''];
  const address = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'El Paso',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: null,
    street_name: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    street_suffix_type: null,
    unit_identifier: null,
    route_number: null,
  };
  const details = card.parcel.sections[0][0];
  if (details.length !== 1 || details[0].id !== card.id || card.active !== true)
    throw Error('Ambiguous assessor schedule');
  const clean = (v) => v.trim().toUpperCase().replace(/\s+/g, ' ');
  if (addresses.length !== 1 || typeof addresses[0] !== 'string')
    throw Error('Expected one assessor situs');
  let street = clean(addresses[0]);
  const listed = details[0].address_list;
  if (listed != null) {
    const sites = Array.isArray(listed) ? listed : JSON.parse(listed);
    if (sites.length !== 1 || clean(sites[0]) !== street) throw Error('Conflicting assessor situs');
  }
  const unit = street.match(/ (?:#\s*|(?:UNIT|APT|STE|SUITE)\s+#?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/);
  if (unit) {
    address.unit_identifier = unit[1];
    street = street.slice(0, unit.index);
  }
  if (/[#,;/]|\b(?:UNIT|APT|STE|SUITE|BLDG|UNKNOWN|UNASSIGNED|TBD)\b/.test(street))
    throw Error('Ambiguous street or unit');
  const parts = street.split(' ');
  if (!/^[1-9]\d*[A-Z]?$/.test(parts[0])) throw Error('Missing situs number');
  address.street_number = parts.shift();
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/;
  if (direction.test(parts[0])) address.street_pre_directional_text = parts.shift();
  if (direction.test(parts[parts.length - 1])) address.street_post_directional_text = parts.pop();
  const suffix =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix && parts.length > 1) {
    address.street_suffix_type = suffix;
    parts.pop();
  }
  if (!parts.length || parts.some((s) => direction.test(s)) || !/[A-Z]/.test(parts.join(' ')))
    throw Error('Missing or ambiguous situs street');
  address.street_name = parts.join(' ');
  return address;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const matched = await collateral(input, readCapture);
  const { id, recorded: recording_date } = matched;
  async function source(key, entities) {
    const to = 'source_http_request_' + key.replace(/-/g, '_');
    await writeJson(to, input.captures.captures.find((c) => c.name === key).request);
    for (const from of entities)
      await writeRelationship({
        type: from + '_has_source_http_request',
        name: 'rel_' + from + '_' + to,
        from,
        to,
      });
  }
  await writeJson('loan', {
    loan_identifier: '08041:' + id,
    recording_date,
    borrower_count: null,
    condominium_rider_indicator: null,
    end_date: null,
    interest_rate_type: null,
    lender_name: null,
    lien_priority_type: null,
    loan_amount: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    loan_term_months: null,
    mers_mortgage_identification_number: null,
    mortgage_type: null,
    note_amount: null,
    note_date: null,
    note_rate_percent: null,
    occupancy: null,
    planned_unit_development_rider_indicator: null,
    prepayment_penalty_indicator: null,
    property_address_as_written: null,
    trustee_name: null,
    ...matched.loan,
  });
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: id });
  await writeJson('normalized_address', matched.address);
  await writeRelationship({
    type: 'loan_has_address',
    name: 'rel_address',
    from: 'loan',
    to: 'normalized_address',
  });
  await writeRelationship({ type: 'loan_has_deed', name: 'rel_deed', from: 'loan', to: 'deed' });
  await writeJson('parcel', { parcel_identifier: matched.parcel });
  if (matched.recorder) await source('instrument', ['loan', 'deed']);
  else await source('street-search', ['parcel', 'normalized_address']);
  await writeRelationship({
    type: 'parcel_has_loan',
    name: 'rel_parcel',
    from: 'parcel',
    to: 'loan',
  });
  await source('trustee-basics', ['loan', 'deed']);
  await source('trustee-property', ['loan', 'normalized_address']);
  await source('card', ['parcel', 'normalized_address']);
  async function party(type, index, data, sources) {
    const from = type + '_' + (index + 1);
    await writeJson(from, data);
    await writeRelationship({
      type: type + '_has_loan',
      name: 'rel_' + from + '_loan',
      from,
      to: 'loan',
    });
    for (const key of sources)
      await writeRelationship({
        type: type + '_has_source_http_request',
        name: 'rel_' + from + '_' + key,
        from,
        to: 'source_http_request_' + key,
      });
  }
  for (const [index, name] of matched.companies.entries())
    await party('company', index, { name, sunbiz_document_number: null }, ['trustee_basics']);
  for (const [index, entry] of matched.people.entries()) {
    const sources = ['trustee_basics'];
    if (entry.recorder) sources.push('instrument');
    if (entry.assessor) sources.push('card');
    await party('person', index, entry.person, sources);
  }
}
