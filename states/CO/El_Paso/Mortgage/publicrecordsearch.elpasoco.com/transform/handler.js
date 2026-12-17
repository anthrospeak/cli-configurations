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
    if (values.DOCUMENT_TYPE_DESC !== 'DEED OF TRUST') throw Error('Unexpected recorder document type');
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
  await writeJson(
    'source_http_request',
    input.captures.captures.find((c) => c.name === 'instrument').request,
  );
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
  });
  await writeRelationship({
    type: 'loan_has_address',
    name: 'rel_address',
    from: 'loan',
    to: 'normalized_address',
  });
  await writeRelationship({ type: 'loan_has_deed', name: 'rel_deed', from: 'loan', to: 'deed' });
  for (const from of ['loan', 'deed', 'normalized_address']) {
    await writeRelationship({
      type: from + '_has_source_http_request',
      name: 'rel_source_' + from,
      from,
      to: 'source_http_request',
    });
  }
}
