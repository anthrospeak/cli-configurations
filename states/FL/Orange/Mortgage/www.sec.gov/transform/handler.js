import { load } from 'cheerio';
// The OCPA card lists the section first. The GIS key starts with range.
function cardId($) {
  const parts = $('h1')
    .first()
    .text()
    .match(
      /Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
    );
  if (!parts) throw Error('Missing OCPA property record heading');
  return parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
}
function address(line, city, zip = null, plus = null) {
  const parts = line.trim().toUpperCase().split(/\s+/);
  const num = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null;
  const unit = parts.findIndex((s) => /^(?:#|APT$|UNIT$|STE$)/.test(s));
  const unitId =
    unit < 0
      ? null
      : parts
          .splice(unit)
          .join(' ')
          .replace(/^(?:#|UNIT|APT|STE)\s*/, '') || null;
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
  if (!parts.length || !city) throw Error('Incomplete situs address');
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

// The existing financing is a single debt. Never apportion the original
// principal across the addresses or substitute the later purchase price.
function financing(text, instrument, situs, legal) {
  const existing = text.match(
    /Existing Financing\s*["”] shall mean the loan in the original principal amount of \$([\d,]+(?:\.\d+)?) secured by [^.]{0,120}Mortgage,[^.]{0,300}in favor of the Existing Lender and recorded in the Official Records of Orange County, Florida as Instrument No\. (\d{11})\b/i,
  );
  if (existing?.[2] === instrument) {
    const definition = text.match(
      /commonly known as (.{10,1500}?)\(collectively, the [“"]\s*Property\s*[”"]\)/i,
    );
    const streets = [
      ...(definition?.[1] || '').matchAll(
        /located at (\d+) ([A-Z .'-]+?) (Parkway|Road|Boulevard|Street|Drive|Avenue), Orlando, Florida\b/gi,
      ),
    ];
    const suffix = {
      PARKWAY: 'Pkwy',
      ROAD: 'Rd',
      BOULEVARD: 'Blvd',
      STREET: 'St',
      DRIVE: 'Dr',
      AVENUE: 'Ave',
    };
    const exact = streets.filter(
      (m) =>
        m[1] === situs.street_number &&
        m[2].toUpperCase() === situs.street_name &&
        suffix[m[3].toUpperCase()] === situs.street_suffix_type,
    );
    if (
      exact.length !== 1 ||
      situs.city_name !== 'ORLANDO' ||
      situs.unit_identifier ||
      situs.street_pre_directional_text ||
      situs.street_post_directional_text
    )
      throw Error('Card situs is not a unique address in the financed Property definition');
    const lender = text.match(
      /Existing Lender\s*["”] means, collectively, (.{3,300}?), and their respective successors/i,
    );

    // The agreement identifies the mortgagor as Seller. It does not reproduce the original note.
    const seller = text.match(
      /by and between (.{2,130}? LLC), a \w+ limited liability company \([“"]\s*Seller\s*[”"]\)/i,
    );
    return {
      loan_amount: Number(existing[1].replace(/,/g, '')),
      lender_name: lender?.[1] || null,
      mortgagor: /made by Seller in favor of/i.test(existing[0]) ? seller?.[1] : null,
    };
  }

  // In a restatement, recital B identifies the original mortgage. Subsequent
  // assignments, the new balance, and easements in Exhibit A are separate.
  const debt = text.match(
    /The Original Note is secured by a Multifamily Mortgage, Assignment of Rents and Security Agreement dated [^,]{5,20}, \d{4}, from Original Borrower to the Original Payee, recorded among the Public Records of Orange County, Florida as Document #(\d{11}) \([“"]Original Mortgage[”"]\)/i,
  );
  const note = text.match(
    /Lender is the holder of a Multifamily Note dated ([A-Z]+ \d{1,2}, \d{4}), in the original principal amount of \$([\d,]+\.\d\d) \([“"]Original Note[”"]\) made by .{1,250}?payable to the order of (.{2,100}?), a [A-Z]+ limited liability company \(the [“"]Original Payee[”"]\)/i,
  );
  if (debt?.[1] !== instrument || !note) throw Error('No matching original mortgage and note');
  const land = text.match(
    /EXHIBIT A DESCRIPTION OF THE LAND PARCEL 1: \(Fee Simple Estate\): Lots (\d+) and (\d+), ([A-Z0-9 ’'-]+), according to the plat thereof, as recorded in Plat Book (\d+), Page (\d+), of the Public Records of Orange County, Florida/i,
  );
  const card = legal.match(/^([A-Z0-9 ’'-]+) (\d+)\/(\d+) LOT (\d+)$/i);
  const tract = (s) => s.toUpperCase().replace(/['’]/g, '');
  if (
    !land ||
    !card ||
    tract(land[3]) !== tract(card[1]) ||
    land[4] !== card[2] ||
    land[5] !== card[3] ||
    ![land[1], land[2]].includes(card[4])
  )
    throw Error('OCPA legal description does not match the fee estate');

  const borrower = note[0].match(
    /Original Note\s*[”"]\) made by (.{2,130}?), a \w+ limited liability company \([“"]\s*Original Borrower\s*[”"]\)/i,
  );
  const principal = Number(note[2].replace(/,/g, ''));
  return {
    loan_amount: principal,
    mortgagor: borrower?.[1],
    borrower_count: borrower ? 1 : null,
    note_amount: principal,
    lender_name: note[3],
    note_date: new Date(note[1] + ' UTC').toISOString().slice(0, 10),
  };
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: type + '_' + from + '_' + to, from, to });
  const captures = input.captures.captures;
  const exhibit = captures.find((c) => /^exhibit-\d{11}$/.test(c.name));
  const card = captures.find((c) => c.name === 'property-card');
  if (!exhibit || !card) throw Error('Need an SEC exhibit and an OCPA card');
  const instrument = exhibit.name.slice(8);
  for (const [capture, name] of [
    [exhibit, 'source_http_request_exhibit'],
    [card, 'source_http_request_card'],
  ]) {
    const doc = input.capture_documents?.[capture.name];
    if (!doc || !capture.request)
      throw Error('Use --embed-captures with an original prepare response');
    await writeJson(name, capture.request);
    await link('source_http_request_has_source_document', name, doc);
  }
  const source = card.request;
  const $ = load(await readCapture(card.name));
  const id = cardId($);
  const url = 'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id;
  if (source.url !== url || (input.parcel && input.parcel.parcel_identifier !== id))
    throw Error('Property card does not match the request');

  const physical = $('fieldset').filter(
    (_, el) => $(el).find('legend').text().trim() === 'Physical Address',
  );
  const lines = (physical.html() || '')
    .split(/<br\s*\/?>/i)
    .map((s) =>
      s
        .replace(/<legend>.*?<\/legend>/i, '')
        .replace(/<[^>]+>/g, '')
        .trim(),
    )
    .filter(Boolean);
  const city = lines[1]?.match(/^(.+?),\s*FL\s+(\d{5})(?:-(\d{4}))?$/i);
  if (!city) throw Error('OCPA does not provide a complete physical address');
  const situs = address(lines[0], city[1], city[2], city[3]);

  const legal = $('#PropertyDescription').text().trim().replace(/\s+/g, ' ');
  const recorded = load(await readCapture(exhibit.name))('body')
    .text()
    .replace(/\s+/g, ' ');
  const { mortgagor, ...facts } = financing(recorded, instrument, situs, legal);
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
  await link('parcel_has_loan', 'parcel', 'loan');
  await link('loan_has_address', 'loan', 'normalized_address');
}
