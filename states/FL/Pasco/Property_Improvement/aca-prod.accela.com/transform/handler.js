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
  let utilityWritten = false;
  let structureWritten = false;
  let layoutWritten = false;
  const numbers = new Set();
  for (const { name, request: detail } of permits) {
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
      const subdivision = $('#trParcelList .ACA_SmLabel').toArray()
        .map(node => /^Subdivision:\s*(.+)$/i.exec($(node).text().trim())?.[1]).find(Boolean);
      const property = { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null, subdivision };
      // Accela includes a historical parcel snapshot on some permits.
      // Read individual cells to avoid attaching the next label to its value.
      $('#trParcelList td').each((_, cell) => {
        const text = $(cell).text().trim();
        const built = /^ACTUAL YEAR BUILT:\s*([12]\d{3})$/i.exec(text);
        if (built) property.property_structure_built_year = Number(built[1]);
        const zoning = /^ZONING DISTRICT:\s*([A-Z0-9-]+)$/i.exec(text);
        if (zoning && !/^(?:NONE|NULL|NA)$/i.test(zoning[1])) property.zoning = zoning[1];
      });
      if (/Type of Residence:\s*Detached \(Single Family Home\)/i.test($.text().replace(/\s+/g, ' '))) {
        property.structure_form = 'SingleFamilyDetached';
        property.number_of_units = 1;
      }
      if (/^Residential\b/i.test(type)) property.property_usage_type = 'Residential';
      await writeJson('property', property);
      await writeJson('parcel', { parcel_identifier: id });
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

    const values = new Map();
    $('.MoreDetail_ItemColASI.MoreDetail_ItemCol1').each((_, node) => {
      const key = $(node).text().trim().replace(/:\s*$/, '').trim();
      const value = $(node).next('.MoreDetail_ItemCol2').text().replace(/\s+/g, ' ').trim();
      if (key && value) values.set(key, value);
    });
    const work = values.get('Type of Work') || '';
    const scope = $('[id*="_label_projectl"]').closest('h1').next('span').text().replace(/\s+/g, ' ');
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

    if (/change[ -]?out|replacement/i.test(work)) improvement.improvement_action = 'Replacement';
    else if (/^Addition\b/i.test(work)) improvement.improvement_action = 'Addition';
    else if (/\bNEW\s+(?:POOL|SPA)\b/i.test(scope)) improvement.improvement_action = 'New';
    if (/with Screen Roof/i.test(work) && /enclosure/i.test(scope)) improvement.improvement_type = 'ScreenEnclosure';
    for (const [key, field] of [['Inspections Outsourced', 'private_provider_inspections'],
      ['Plans Reviewed Outsourced', 'private_provider_plan_review'], ['Owner Builder', 'is_owner_builder']]) {
      const value = values.get(key);
      if (value === 'Yes' || value === 'No') improvement[field] = value === 'Yes';
    }
    const damage = values.get('Is this Permit for Reconstruction as a Result of Storm Damage?');
    if (/^(?:No|Not Applicable)$/i.test(damage)) improvement.is_disaster_recovery = false;
    else if (/^(?:Yes|Hurricane\b|Tropical Storm\b)/i.test(damage)) improvement.is_disaster_recovery = true;

    // Only use trade rows with a license and an identifiable business line.
    // The same table also lists private plan/inspection providers.
    const contractors = new Map();
    $('#tbl_licensedps td.td_child_left').each((_, column) => {
      const cell = $(column).next('td');
      const license = /\b(?:CAC|CCC|CPC|EC|CRC|RX|CGC|CBC|CFC|CMC)\d{5,10}\b/i.exec(cell.text())?.[0];
      if (!license) return;
      const lines = (cell.html() || '').split(/<br\s*\/?\s*>/i);
      const business = cheerio.load(lines[1] || '').text().replace(/\s+/g, ' ').trim();
      if (/\b(?:INC|LLC|CORP|LTD|DBA|SERVICES|COMPANY)\b/i.test(business)) contractors.set(license, business);
    });
    if (contractors.size) {
      const primary = [...contractors.keys()][0];
      improvement.contractor_type = /^CGC/i.test(primary) ? 'GeneralContractor' :
        /^(?:CRC|CBC)/i.test(primary) ? 'Builder' : 'Specialist';
    }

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
    const processing = await source(history);
    await link('property_improvement_has_source_http_request', stem, processing);
    await link('parcel_has_source_http_request', 'parcel', request);
    if (numbers.size === 1) await link('parcel_has_property_improvement', 'parcel', stem);

    async function attach(kind, data, evidence = request) {
      const name = kind + '_' + index;
      await writeJson(name, data);
      await link('property_improvement_has_' + kind, stem, name);
      await link(kind + '_has_source_http_request', name, evidence);
    }
    const query = detail.multiValueQueryString;
    if (detail.url === 'https://aca-prod.accela.com/PASCO/Cap/CapDetail.aspx' &&
        ['capID1', 'capID2', 'capID3'].every(key => query?.[key]?.[0])) {
      const params = ['Module', 'TabName', 'capID1', 'capID2', 'capID3', 'agencyCode']
        .filter(key => query[key]?.[0]).map(key => key + '=' + encodeURIComponent(query[key][0]));
      await attach('file', {
        name: 'Pasco building permit ' + number, document_type: 'BuildingPermit', original_url: detail.url + '?' + params.join('&'),
      });
    }
    if (improvement.final_inspection_date) {
      await attach('inspection', { permit_number: number, completed_date: improvement.final_inspection_date }, processing);
    }
    let sequence = 0;
    for (const [license, business] of contractors) {
      const suffix = index + '_' + (++sequence);
      const company = 'company_' + suffix;
      const credential = 'license_' + suffix;
      await writeJson(company, { name: business, sunbiz_document_number: null });
      await writeJson(credential, { license_identifier: license });
      await link('property_improvement_has_contractor', stem, company);
      await link('company_has_source_http_request', company, request);
      await link('contractor_has_license', company, credential);
      await link('license_has_source_http_request', credential, request);
    }
    // The group has only one edge each for utility, structure and layout.
    if (!utilityWritten) {
      const utility = emptyUtility();
      if (values.get('Water') === 'Private Well') utility.water_source_type = 'Well';
      if (values.get('Sewer') === 'Private Septic System') utility.sewer_type = 'Septic';
      if (Number(values.get('Condensers (Qty.)')) > 0) {
        utility.hvac_condensing_unit_present = 'Yes';
        utility.hvac_equipment_component = Number(values.get('Air Handlers (Qty.)')) > 0 ?
          'CondenserAndAirHandler' : 'Condenser';
        if (utility.hvac_equipment_component === 'CondenserAndAirHandler' && values.get('Package Units (Qty.)') === '0' &&
            values.get('Mini-Splits') === 'No') {
          utility.hvac_system_configuration = Number(values.get('Heat Pump(s) (Qty.)')) > 0 ? 'HeatPumpSplit' : 'SplitSystem';
        }
        if (Number(values.get('Heat Pump(s) (Qty.)')) > 0) utility.heating_system_type = 'HeatPump';
        const tons = /\b(\d+(?:\.\d+)?)\s*TONS?\b/i.exec(scope);
        const kw = /\b(\d+(?:\.\d+)?)\s*KW\b/i.exec(scope);
        if (tons) utility.hvac_capacity_tons = Number(tons[1]);
        if (kw) utility.hvac_capacity_kw = Number(kw[1]);
      }
      if (Object.values(utility).some(value => value !== null)) {
        await attach('utility', utility);
        utilityWritten = true;
      }
    }
    if (!structureWritten) {
      const structure = emptyStructure();
      if (values.get('Type of Residence') === 'Detached (Single Family Home)') structure.attachment_type = 'Detached';
      if (Number(values.get('Number of Stories')) > 0) structure.number_of_stories = Number(values.get('Number of Stories'));
      if (values.get('Shingle over Shingle') === 'Yes') structure.roof_material_type = 'Shingle';
      if (Object.values(structure).some(value => value !== null)) {
        await attach('structure', structure);
        structureWritten = true;
      }
    }
    if (!layoutWritten && improvement.improvement_status === 'Completed' &&
        /In-Ground Concrete Pool/i.test(work) && /\bNEW POOL\b/i.test(scope)) {
      const layout = {
        space_type: 'Outdoor Pool', space_type_index: '1', is_exterior: true, is_finished: true, size_square_feet: null,
        flooring_material_type: null, has_windows: null, window_design_type: null,
        window_material_type: null, window_treatment_type: null, furnished: null,
        paint_condition: null, flooring_wear: null, clutter_level: null,
        visible_damage: null, countertop_material: null, cabinet_style: null,
        fixture_finish_quality: null, design_style: null, natural_light_quality: null,
        decor_elements: null, pool_type: null, pool_equipment: null,
        spa_type: null, safety_features: null, view_type: null,
        lighting_features: null, condition_issues: null, pool_condition: null,
        pool_surface_type: null, pool_water_quality: null,
      };
      layout.pool_type = 'Concrete';
      if (values.get('Safety Alarm') === 'Yes') layout.safety_features = 'Alarm';
      await attach('layout', layout);
      layoutWritten = true;
    }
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

function emptyStructure() {
  return {
    architectural_style_type: null, attachment_type: null, exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null, exterior_wall_condition: null, exterior_wall_insulation_type: null,
    flooring_material_primary: null, flooring_material_secondary: null, subfloor_material: null,
    flooring_condition: null, interior_wall_structure_material: null, interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null, interior_wall_finish_primary: null, interior_wall_finish_secondary: null,
    interior_wall_condition: null, roof_covering_material: null, roof_underlayment_type: null,
    roof_structure_material: null, roof_design_type: null, roof_condition: null,
    roof_age_years: null, gutters_material: null, gutters_condition: null,
    roof_material_type: null, foundation_type: null, foundation_material: null,
    foundation_waterproofing: null, foundation_condition: null, ceiling_structure_material: null,
    ceiling_surface_material: null, ceiling_insulation_type: null, ceiling_height_average: null,
    ceiling_condition: null, exterior_door_material: null, interior_door_material: null,
    window_frame_material: null, window_glazing_type: null, window_operation_type: null,
    window_screen_material: null, primary_framing_material: null, secondary_framing_material: null,
    structural_damage_indicators: null,
  };
}

function emptyUtility() {
  return {
    cooling_system_type: null, heating_system_type: null, public_utility_type: null,
    sewer_type: null, water_source_type: null, plumbing_system_type: null,
    plumbing_system_type_other_description: null, electrical_panel_capacity: null, electrical_wiring_type: null,
    hvac_condensing_unit_present: null, electrical_wiring_type_other_description: null, solar_panel_type: null,
    solar_panel_type_other_description: null, smart_home_features: null, smart_home_features_other_description: null,
    hvac_unit_condition: null, hvac_unit_issues: null,
  };
}
