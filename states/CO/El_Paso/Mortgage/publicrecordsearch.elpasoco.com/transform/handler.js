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
    if (docs.has(id) && docs.get(id) !== iso) throw Error('Conflicting recording dates');
    docs.set(id, iso);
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
    result[$(dt).text().trim()] = $(dt).next('dd').text().trim();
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

async function collateral(input, readCapture, id, recorded) {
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
  const [year, month, day] = recorded.split('-').map(Number);
  if (deed['Reception #'] !== id || deed['Recorded Date'] !== [month, day, year].join('/'))
    throw Error('Trustee and recorder disagree');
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
    input.captures.captures.find((c) => c.name === 'card').request.url !==
      'https://property.spatialest.com/co/elpaso/api/v1/recordcard/' + parcel
  )
    throw Error('Assessor schedule mismatch');
  const site = tab(property, 'Property');
  const legal = site['Legal Description'];
  const apn = legal.match(/PARCEL ID NUMBER:\s*([\d-]+)/i)?.[1].replace(/-/g, '');
  if (
    (apn && apn !== parcel) ||
    !/^(LOT|TRACT) \w+\b/i.test(legal) ||
    plat(legal) !== plat(details.legalText)
  )
    throw Error('Different legal description');
  const address = site.Address.toUpperCase().match(
    /^([^\r\n]+)\s*[\r\n]+(.+?),\s*CO (\d{5})(?:-(\d{4}))?$/,
  );
  const streets = Array.isArray(header.header_address)
    ? header.header_address
    : JSON.parse(header.header_address);
  const street = address?.[1]
    .trim()
    .replace(/ DRIVE$/, ' DR')
    .replace(/ ROAD$/, ' RD')
    .replace(/ AVENUE$/, ' AVE')
    .replace(/ COURT$/, ' CT')
    .replace(/ STREET$/, ' ST');
  const parts = street?.match(/^(\d+) (.+) (DR|RD|AVE|CT|ST|BLVD|LN|WAY|PL|CIR|TRL|PKWY)$/);
  if (!parts || streets.length !== 1 || streets[0].trim().toUpperCase() !== street)
    throw Error('Trustee address does not match assessor situs');
  const terms = tab(basics, 'Loan Information');
  const principal = terms['Original Principal Balance'];
  if (!/^\$[\d,]+\.\d{2}$/.test(principal)) throw Error('Missing original principal');
  return {
    parcel,
    // The trustee's mailing ZIP can differ from the permit ZIP. The verified
    // assessor situs is the common address across all parcel data groups.
    address: situs(card),
    loan: {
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
  if (addresses.length !== 1) return address;
  const parts = addresses[0].trim().toUpperCase().split(/\s+/);
  if (!/^\d+[A-Z]?$/.test(parts[0])) return address;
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
  if (parts.length && !parts.some((s) => direction.test(s))) address.street_name = parts.join(' ');
  return address;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('instrument'));
  const docs = records($);
  const [[id, recording_date]] = docs;
  if (
    docs.size !== 1 ||
    (input.captures.request_identifier && input.captures.request_identifier !== id)
  ) {
    throw Error('Expected one matching instrument');
  }
  const matched = input.captures.captures.some((c) => c.name !== 'instrument')
    ? await collateral(input, readCapture, id, recording_date)
    : null;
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
    ...matched?.loan,
  });
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: id });
  // The public index establishes recording jurisdiction but does not identify a street address.
  await writeJson('normalized_address', {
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
    ...matched?.address,
  });
  await writeRelationship({
    type: 'loan_has_address',
    name: 'rel_address',
    from: 'loan',
    to: 'normalized_address',
  });
  await writeRelationship({ type: 'loan_has_deed', name: 'rel_deed', from: 'loan', to: 'deed' });
  await source('instrument', matched ? ['loan', 'deed'] : ['loan', 'deed', 'normalized_address']);
  if (matched) {
    await writeJson('parcel', { parcel_identifier: matched.parcel });
    await writeRelationship({
      type: 'parcel_has_loan',
      name: 'rel_parcel',
      from: 'parcel',
      to: 'loan',
    });
    await source('trustee-basics', ['loan', 'deed']);
    await source('trustee-property', ['loan', 'normalized_address']);
    await source('card', ['parcel', 'normalized_address']);
  }
}
