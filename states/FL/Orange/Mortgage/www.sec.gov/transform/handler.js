import { load } from 'cheerio';
function propertyCard($) {
  const heading = $('h1');
  const parts = heading
    .text()
    .trim()
    .match(
      /^Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
    );
  if (heading.length !== 1 || !parts) throw Error('Missing unique OCPA property heading');
  const id = parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
  const physical = $('fieldset')
    .filter((_, el) => $(el).children('legend').text().trim() === 'Physical Address')
    .clone();
  if (physical.length !== 1) throw Error('Missing unique physical address');
  physical.find('legend').remove();
  physical.find('br').replaceWith('\n');
  const lines = physical
    .text()
    .split(/\n/)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  const city = lines[1]?.match(/^([A-Z][A-Z .'-]*),\s*FL\s+(\d{5})(?:-(\d{4}))?$/i);
  if (lines.length !== 2 || !city || city[2] === '00000')
    throw Error('Incomplete OCPA physical address');
  const situs = address(lines[0], city[1], city[2], city[3]);
  if (
    /\b(?:condo|condominium)\b/i.test($('#PropertyUse').text()) &&
    !situs.unit_identifier &&
    /\bUNIT\s+[A-Z0-9]/i.test($('#PropertyDescription').text())
  )
    throw Error('Missing condominium unit');
  return { id, situs, street: lines[0].toUpperCase() };
}
function address(line, city, zip = null, plus = null) {
  const parts = line.trim().toUpperCase().split(/\s+/);
  const num = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null;
  const unit = parts.findIndex((s) => /^(?:#|APT$|UNIT$|STE$|SUITE$)/.test(s));
  const unitId =
    unit < 0
      ? null
      : parts
          .splice(unit)
          .join(' ')
          .replace(/^(?:#|UNIT|APT|STE|SUITE)\s*/, '') || null;
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffixes =
    'Blvd Pike Ldg Cv Hwy Ave Row Cir Trl Way Aly Pkwy Dr Pt Lndg Rd Ter Bnd Plz St Ln Trce Gln Pl Path Run Xing Pass Mnr Sq Ct Loop Walk Grv'.split(
      ' ',
    );
  const suffix =
    parts.length > 1 && suffixes.find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  if (
    !num ||
    !/^[1-9]/.test(num) ||
    !parts.length ||
    !city ||
    !/[A-Z]/.test(parts.join(' ')) ||
    /^(?:UNKNOWN|UNASSIGNED|TBD|NONE|N\/A|NO ADDRESS)$/.test(parts.join(' ')) ||
    (unit >= 0 && !/^[A-Z0-9][A-Z0-9.-]*$/.test(unitId || ''))
  )
    throw Error('Incomplete street or unit');
  return {
    street_number: num,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unitId,
    route_number: null,
    city_name: city.toUpperCase(),
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Orange',
    postal_code: zip,
    plus_four_postal_code: plus,
  };
}

// Parse just the defined original obligation. Assignment, assumption and later
// advance identifiers elsewhere in the filing are never recording selectors.
function obligation(text) {
  const existing = [
    ...text.matchAll(
      /Existing Financing\s*["”] shall mean the loan in the original principal amount of \$([\d,]+(?:\.\d\d)?) secured by [^.]{0,120}Mortgage,[^.]{0,300}made by Seller in favor of the Existing Lender and recorded in the Official Records of Orange County, Florida as Instrument No\. (\d{11})\b/gi,
    ),
  ];
  const mortgages = [
    ...text.matchAll(
      /The Original Note is secured by a Multifamily Mortgage, Assignment of Rents and Security Agreement dated ([A-Z]+ \d{1,2}, \d{4}), from Original Borrower to the Original Payee, recorded among the Public Records of Orange County, Florida as Document #(\d{11}) \([“"]Original Mortgage[”"]\)/gi,
    ),
  ];
  if (existing.length + mortgages.length !== 1) return null;
  if (existing.length) {
    const definitions = [
      ...text.matchAll(
        /Seller is the owner of fee interests .{1,300}?commonly known as (.{10,1500}?)\(collectively, the [“"]\s*Property\s*[”"]\)/gi,
      ),
    ];
    if (
      definitions.length !== 1 ||
      !/liens securing the Existing Financing/i.test(text) ||
      !/deed\(s\) of trust related to the Existing Financing.{1,410}indebtedness that encumbers the Property/i.test(
        text,
      )
    )
      return null;
    const definition = definitions[0][1];
    const suffixes = {
      PARKWAY: 'PKWY',
      ROAD: 'RD',
      BOULEVARD: 'BLVD',
      STREET: 'ST',
      DRIVE: 'DR',
      AVENUE: 'AVE',
    };
    const sites = [
      ...definition.matchAll(
        /located at (\d+ [A-Z .'-]+?) (Parkway|Road|Boulevard|Street|Drive|Avenue), Orlando, Florida\b/gi,
      ),
    ].map((m) => ({ street: m[1].toUpperCase() + ' ' + suffixes[m[2].toUpperCase()] }));
    if (
      !sites.length ||
      sites.length !== (definition.match(/located at /gi) || []).length ||
      new Set(sites.map((s) => s.street)).size !== sites.length
    )
      return null;
    const lender = text.match(
      /Existing Lender\s*["”] means, collectively, (.{3,300}?), and their respective successors/i,
    );
    const seller = text.match(
      /by and between (.{2,130}? LLC), a \w+ limited liability company \([“"]\s*Seller\s*[”"]\)/i,
    );
    return {
      instrument: existing[0][2],
      sites,
      amount: principal(existing[0][1]),
      mortgagor: seller?.[1],
      lender: lender?.[1],
    };
  }
  const notes = [
    ...text.matchAll(
      /Lender is the holder of a Multifamily Note dated ([A-Z]+ \d{1,2}, \d{4}), in the original principal amount of \$([\d,]+\.\d\d) \([“"]Original Note[”"]\) made by (.{1,150}?), a \w+ limited liability company \([“"]Original Borrower[”"]\) and payable to the order of (.{2,100}?), a [A-Z]+ limited liability company \(the [“"]Original Payee[”"]\)/gi,
    ),
  ];
  const lands = [
    ...text.matchAll(
      /EXHIBIT A DESCRIPTION OF THE LAND PARCEL 1: \(Fee Simple Estate\): Lots (\d+) and (\d+), ([A-Z0-9 ’'-]+), according to the plat thereof, as recorded in Plat Book (\d+), Page (\d+), of the Public Records of Orange County, Florida/gi,
    ),
  ];
  if (
    notes.length !== 1 ||
    lands.length !== 1 ||
    notes[0][1] !== mortgages[0][1] ||
    !/restate the Original Mortgage in its entirety/i.test(text) ||
    !/Mortgaged Property, including the Land located in Orange County, State of Florida and described in Exhibit A/i.test(
      text,
    )
  )
    return null;
  const [, first, second, tract, book, page] = lands[0];
  if (first === second) return null;
  const [, date, amount, mortgagor, lender] = notes[0];
  const stamp = new Date(date + ' UTC');
  const [month, day, year] = date.replace(',', '').split(' ');
  if (
    stamp.getUTCDate() !== +day ||
    stamp.getUTCFullYear() !== +year ||
    'January February March April May June July August September October November December'.split(
      ' ',
    )[stamp.getUTCMonth()] !== month
  )
    return null;
  return {
    instrument: mortgages[0][2],
    sites: [first, second].map((lot) => ({ lot, tract, book, page })),
    amount: principal(amount),
    mortgagor,
    lender,
    date: stamp.toISOString().slice(0, 10),
  };
}
function principal(raw) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(raw) || !(Number(raw.replace(/,/g, '')) > 0))
    throw Error('Invalid principal');
  return Number(raw.replace(/,/g, ''));
}
const archive =
  /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/[1-9]\d*\/\d{18}\/[\w-][\w.-]*\.html?$/i;
const gisBase =
  'https://vgispublic.ocpafl.org/server/rest/services/DYNAMIC/Dynamic_Layers/MapServer/';
function gisQuery(site, sub) {
  const layer = !site.street && !sub ? 17 : 10;
  const where = site.street
    ? "SITUS = '" + site.street.replace(/'/g, "''") + "'"
    : !sub
      ? "SUBDIVISION_PLAT = '" + site.book + "' AND SUBDIVISION_PAGE = '" + site.page + "'"
      : "PARCEL LIKE '" + sub + "%'";
  const fields =
    layer === 17
      ? 'SUBDIVISION_NAME,SUBDIVISION_PLAT,SUBDIVISION_PAGE,RTS_ID,SUBDIVISION_NO'
      : 'PARCEL,SITUS,SITUS_CITY,SITUS_ZIP,UNIT_NUM';
  return {
    method: 'GET',
    url: gisBase + layer + '/query',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['100'],
      f: ['json'],
    },
  };
}
function attributes(data) {
  if (!Array.isArray(data.features) || data.exceededTransferLimit)
    throw Error('Incomplete OCPA GIS response');
  return data.features.map((x) => x.attributes);
}
function subdivision(site, data) {
  const tract = (s) =>
    s
      .toUpperCase()
      .replace(/[’']/g, '')
      .replace(/\bTRACT\b/g, 'TR');
  const matches = attributes(data).filter(
    (a) =>
      a.SUBDIVISION_PLAT === site.book &&
      a.SUBDIVISION_PAGE === site.page &&
      tract(a.SUBDIVISION_NAME) === tract(site.tract),
  );
  if (
    matches.length !== 1 ||
    !/^\d{6}$/.test(matches[0].RTS_ID) ||
    !/^[A-Z0-9]{4}$/.test(matches[0].SUBDIVISION_NO)
  )
    throw Error('Ambiguous subdivision');
  return matches[0].RTS_ID + matches[0].SUBDIVISION_NO;
}
function candidate(site, sub, data) {
  // A lot suffix is a lookup aid only. Require the card's full fee-simple
  // description below before accepting this GIS candidate.
  const matches = attributes(data).filter((a) =>
    site.street
      ? a.SITUS === site.street
      : a.PARCEL === sub + '00' + site.lot.padStart(2, '0') + '0',
  );
  if (matches.length !== 1 || !/^\d{6}[A-Z0-9]{9}$/.test(matches[0].PARCEL) || matches[0].UNIT_NUM)
    throw Error('No unique whole-parcel GIS match');
  return matches[0];
}
function verifyCard(site, feature, $) {
  const card = propertyCard($);
  if (
    card.id !== feature.PARCEL ||
    card.street !== feature.SITUS ||
    card.situs.unit_identifier ||
    card.situs.city_name !== feature.SITUS_CITY.toUpperCase() ||
    card.situs.postal_code !== feature.SITUS_ZIP
  )
    throw Error('GIS and card identity differ');
  if (site.street) {
    if (card.street !== site.street || card.situs.city_name !== 'ORLANDO')
      throw Error('Wrong collateral street');
  } else {
    const legal = $('#PropertyDescription').text().trim().replace(/\s+/g, ' ');
    const norm = (s) => s.toUpperCase().replace(/[’']/g, '');
    if (norm(legal) !== norm(site.tract + ' ' + site.book + '/' + site.page + ' LOT ' + site.lot))
      throw Error('Wrong fee estate');
  }
  return card;
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: type + '_' + from + '_' + to, from, to });
  const captures = input.captures.captures;
  const exhibit = captures.find((c) => /^exhibit-[1-9]\d*$/.test(c.name));
  const ordinal = exhibit?.name.slice(8);
  if (
    !archive.test(exhibit?.request?.url) ||
    input.captures.request_identifier !== exhibit.request.url + '#' + ordinal
  )
    throw Error('Missing or unrelated SEC exhibit');
  const filing = load(await readCapture(exhibit.name));
  filing('script,style').remove();
  const deal = obligation(filing('body').text().replace(/\s+/g, ' '));
  const site = deal?.sites[+ordinal - 1];
  if (!site) throw Error('Missing mortgage or collateral definition');
  const requests = [[exhibit, 'exhibit']];
  async function lookup(name, sub) {
    const capture = captures.find((c) => c.name === name);
    const expected = gisQuery(site, sub);
    const request = capture?.request;
    if (
      request?.url !== expected.url ||
      Object.entries(expected.multiValueQueryString).some(
        ([k, v]) => JSON.stringify(request.multiValueQueryString?.[k]) !== JSON.stringify(v),
      )
    )
      throw Error('Wrong GIS query');
    requests.push([capture, name]);
    return JSON.parse(await readCapture(name));
  }
  const sub = site.street ? null : subdivision(site, await lookup('plat'));
  const feature = candidate(site, sub, await lookup('parcels', sub));
  const card = captures.find((c) => c.name === 'property-card');
  const { id, situs } = verifyCard(site, feature, load(await readCapture('property-card')));
  if (card?.request?.url !== 'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id)
    throw Error('Unrelated OCPA request');
  requests.push([card, 'card']);
  if (
    requests.length !== captures.length ||
    requests.some(([c]) => !input.capture_documents?.[c.name] || c.request.method !== 'GET')
  )
    throw Error('Expected embedded exhibit, GIS and card');
  for (const [capture, key] of requests) {
    const name = 'source_http_request_' + key;
    await writeJson(name, capture.request);
    await link(
      'source_http_request_has_source_document',
      name,
      input.capture_documents[capture.name],
    );
  }
  const { instrument, mortgagor } = deal;
  // The amount belongs to the whole instrument and is never split by parcel.
  const facts = { loan_amount: deal.amount, lender_name: deal.lender || null };
  if (deal.date)
    Object.assign(facts, { note_date: deal.date, note_amount: deal.amount, borrower_count: 1 });
  await writeJson('loan', {
    loan_identifier: '12095:' + instrument,
    borrower_count: null,
    end_date: null,
    property_address_as_written: null,
    // An instrument date alone does not establish recording or funding.
    recording_date: null,
    loan_closing_date: null,
    note_date: null,
    loan_term_months: null,
    loan_purpose_type: null,
    mortgage_type: null,
    note_amount: null,
    note_rate_percent: null,
    lien_priority_type: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    interest_rate_type: null,
    trustee_name: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,

    ...facts,
  });
  await writeJson('deed', { deed_type: 'Mortgage', instrument_number: instrument });
  await link('loan_has_deed', 'loan', 'deed');
  await link('deed_has_source_http_request', 'deed', 'source_http_request_exhibit');
  if (mortgagor) {
    await writeJson('company', { name: mortgagor, sunbiz_document_number: null });
    await link('company_has_loan', 'company', 'loan');
    await link('company_has_source_http_request', 'company', 'source_http_request_exhibit');
  }
  await writeJson('parcel', { parcel_identifier: id });
  await writeJson('normalized_address', situs);
  await link('loan_has_source_http_request', 'loan', 'source_http_request_exhibit');
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_card');
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_card',
  );
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_parcels');
  if (sub) await link('parcel_has_source_http_request', 'parcel', 'source_http_request_plat');
  await link('parcel_has_loan', 'parcel', 'loan');
  await link('loan_has_address', 'loan', 'normalized_address');
}
