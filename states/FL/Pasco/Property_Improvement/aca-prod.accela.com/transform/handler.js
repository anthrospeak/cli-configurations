import * as cheerio from 'cheerio';

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const capture = input.captures.captures.find(item => item.name === name);
    const stem = 'source_http_request_' + name.replace(/-/g, '_');
    await writeJson(stem, capture.request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  const permits = input.captures.captures.filter(item => /^permit-\d+$/.test(item.name));
  if (!permits.length) throw Error('Missing Accela detail');
  let parcel;
  let primaryAddress;
  const numbers = new Set();
  for (const { name } of permits) {
    const $ = cheerio.load(await readCapture(name));
    const number = $('#ctl00_PlaceHolderMain_lblPermitNumber').text().trim();
    const type = $('#ctl00_PlaceHolderMain_lblPermitType').text().trim();
    const status = $('#ctl00_PlaceHolderMain_lblRecordStatus').text().trim();
    const ids = $('#trParcelList').text().match(/\b\d{2} \d{2} \d{2} [A-Z0-9]{4} [A-Z0-9]{5} [A-Z0-9]{4}\b/gi) || [];
    if (new Set(ids).size !== 1 || !number || !type || numbers.has(number)) throw Error('Ambiguous Accela permit');
    numbers.add(number);
    const id = ids[0].replace(/ /g, '-');
    if (id !== (parcel || input.parcel?.parcel_identifier || id)) throw Error('Permit parcel mismatch');
    if (!parcel) {
      parcel = id;
      await writeJson('property', { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null });
    }
    const request = await source(name);
    await link('property_has_source_http_request', 'property', request);
    const index = name.split('-')[1];
    const stem = 'property_improvement_' + index;
    const location = 'normalized_address_1';
    const site = $('#tbl_worklocation td.NotBreakWord').first();
    const street = site.find('.fontbold').first().text().replace(/\s+/g, ' ').trim().toUpperCase();
    // Some permits append coordinates on lines after the postal code.
    const city = site.text().replace(/\s+/g, ' ').trim().toUpperCase().slice(street.length)
      .replace(/\*/g, '').replace(/LATITUDE:\s*-?\d+(?:\.\d+)?\s*LONGITUDE:\s*-?\d+(?:\.\d+)?\s*$/, '').trim();
    // The group has one address edge and multiple property-to-improvement
    // edges. Only combine records at the same verified parcel and work site.
    const siteAddress = address(street, city);
    if (!primaryAddress) {
      primaryAddress = siteAddress;
      await writeJson(location, primaryAddress);
    } else if (JSON.stringify(siteAddress) !== JSON.stringify(primaryAddress)) {
      throw Error('Permit work sites differ on this parcel');
    }
    await link('normalized_address_has_source_http_request', location, request);

    const category = [
      [/demolition/i, 'Demolition'], [/roof/i, 'Roofing'], [/electri/i, 'Electrical'],
      [/mechanical|hvac/i, 'MechanicalHVAC'], [/plumb/i, 'Plumbing'], [/pool|spa\b/i, 'PoolSpaInstallation'],
      [/fence/i, 'Fencing'], [/solar/i, 'Solar'], [/addition/i, 'BuildingAddition'],
      [/window|door/i, 'ExteriorOpeningsAndFinishes'], [/screen enclosure/i, 'ScreenEnclosure'],
      [/mobile home/i, 'MobileHomeRV'], [/residential/i, 'ResidentialConstruction'],
      [/commercial/i, 'CommercialConstruction'], [/building/i, 'GeneralBuilding'],
    ].find(([re]) => re.test(type));
    const states = {
      'Fees Pending': 'Planned', 'Awaiting Revisions': 'Planned', 'In Review': 'Planned',
      'Permit Issued': 'Permitted', Issued: 'Permitted', 'In Progress': 'InProgress',
      'On Hold': 'OnHold', Withdrawn: 'Cancelled', Cancelled: 'Cancelled', Voided: 'Cancelled',
      Completed: 'Completed', Finaled: 'Completed', Closed: 'Completed',
    };
    const improvement = {
      permit_number: number, improvement_type: category?.[1] ?? null, improvement_status: states[status] ?? null,
      contractor_type: null, completion_date: null,
    };
    if (/demolition/i.test(type)) improvement.improvement_action = 'Remove';
    else if (/alteration/i.test(type)) improvement.improvement_action = 'Alteration';
    else if (/re-?roof|replacement/i.test(type)) improvement.improvement_action = 'Replacement';

    const history = 'processing-' + index;
    const html = JSON.parse(await readCapture(history)).d;
    const events = cheerio.load(html).text().replace(/\s+/g, ' ');
    // Accela also prints task due dates. Only read dated, explicit outcomes.
    for (const match of events.matchAll(/Marked as (Permit Issued|Final Inspection Complete|Permit Closed|Final CC|Final CO) on (\d{2})\/(\d{2})\/(\d{4})/gi)) {
      const event = match[1].toLowerCase();
      const date = match[4] + '-' + match[2] + '-' + match[3];
      if (event === 'permit issued') improvement.permit_issue_date = date;
      if (event === 'final inspection complete') improvement.final_inspection_date = date;
      if (event === 'permit closed') improvement.permit_close_date = date;
      if (event === 'final cc' || event === 'final co') improvement.completion_date = date;
    }
    await writeJson(stem, improvement);
    await link('property_improvement_has_source_http_request', stem, await source(history));
    await link('property_has_property_improvement', 'property', stem);
    if (numbers.size === 1) await link('property_improvement_has_address', stem, location);
    await link('property_improvement_has_source_http_request', stem, request);
  }
}
function address(street, locality) {
  const place = /^([A-Z '\-]+?),?\s+FL\s+(\d{5})(?:-(\d{4}))?$/.exec(locality);
  if (!street || !place) throw Error('Missing or unsupported Pasco physical address');
  const tokens = street.split(' ');
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(tokens[0]) ? tokens.shift() : null;
  const direction = /^(?:N|E|S|W|NE|SE|NW|SW)$/;
  const pre = direction.test(tokens[0]) ? tokens.shift() : null;
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null;
  const suffixes = {
    BOULEVARD: 'Blvd', DRIVE: 'Dr', STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', LANE: 'Ln',
    COURT: 'Ct', WAY: 'Way', TERRACE: 'Ter', PLACE: 'Pl', HIGHWAY: 'Hwy', CIRCLE: 'Cir',
    TRAIL: 'Trl', PARKWAY: 'Pkwy', LOOP: 'Loop', PATH: 'Path',
  };
  const suffix = tokens.length > 1 && suffixes[tokens[tokens.length - 1]];
  if (suffix) tokens.pop();
  if (!tokens.length) throw Error('No Pasco street name');
  return {
    street_number: number, street_name: tokens.join(' '), street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    city_name: place[1], state_code: 'FL', county_name: 'Pasco', country_code: 'US',
    postal_code: place[2], plus_four_postal_code: place[3] || null, route_number: null, unit_identifier: null,
  };
}
