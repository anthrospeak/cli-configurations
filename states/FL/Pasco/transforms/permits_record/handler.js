import * as cheerio from 'cheerio';

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const capture = input.captures.captures.find((item) => item.name === name);
    const stem = 'source_http_request_' + name.replace(/-/g, '_');
    await writeJson(stem, capture.request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  const captures = input.captures.captures;
  if (captures.length !== 1 || captures[0].name !== 'permit-1')
    throw invalidSourceRecord;
  const { name, request: detail } = captures[0];
  const $ = cheerio.load(await readCapture(name));
  const number = $('#ctl00_PlaceHolderMain_lblPermitNumber').text().trim();
  const type = $('#ctl00_PlaceHolderMain_lblPermitType').text().trim();
  const status = $('#ctl00_PlaceHolderMain_lblRecordStatus').text().trim();
  const ids =
    $('#trParcelList')
      .text()
      .match(/\b\d{2} \d{2} \d{2} [A-Z0-9]{4} [A-Z0-9]{5} [A-Z0-9]{4}\b/gi) || [];
  if (!/^[A-Z0-9]+(?:[.-][A-Z0-9]+)*$/.test(number) || !type) throw Error('Ambiguous Accela permit');
  // The work site is independent of the optional parcel snapshot.
  const id = new Set(ids).size === 1 ? ids[0].replace(/ /g, '-') : null;
  const selector = input.captures.request_identifier;
  if (selector !== number) throw Error('Permit number mismatch');
  const action = $('form#aspnetForm').attr('action') || '';
  const keys = ['Module', 'TabName', 'capID1', 'capID2', 'capID3', 'agencyCode'];
  const query = detail.multiValueQueryString;
  if (
    detail.method !== 'GET' ||
    detail.url !== 'https://aca-prod.accela.com/PASCO/Cap/CapDetail.aspx' ||
    !/^\.\/CapDetail\.aspx\?/.test(action) ||
    !keys.every((key) => {
      const value = query?.[key]?.[0];
      return (
        query?.[key]?.length === 1 &&
        /^[A-Z0-9]+$/i.test(value) &&
        action.split(/[?&]/).filter((part) => part === key + '=' + value).length === 1
      );
    }) ||
    query.Module[0] !== 'Building' ||
    query.TabName[0] !== 'Building' ||
    query.agencyCode[0] !== 'PASCO'
  ) {
    throw Error('Unverified Pasco building record');
  }
  const request = await source(name);
  if (id) {
    const subdivision = $('#trParcelList .ACA_SmLabel')
      .toArray()
      .map((node) => /^Subdivision:\s*(.+)$/i.exec($(node).text().trim())?.[1])
      .find(Boolean);
    const property = {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      subdivision,
    };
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
    }
    if (/^Residential\b/i.test(type)) property.property_usage_type = 'Residential';
    await writeJson('property', property);
    await writeJson('parcel', { parcel_identifier: id });
    await link('property_has_source_http_request', 'property', request);
  }
  const index = name.split('-')[1];
  const stem = 'property_improvement_' + index;
  const location = 'normalized_address_1';
  const site = $('#tbl_worklocation td.NotBreakWord');
  if (site.length !== 1 || site.find('.fontbold').length !== 1)
    throw invalidSourceRecord;
  const street = site.find('.fontbold').first().text().replace(/\s+/g, ' ').trim().toUpperCase();
  // Some permits append coordinates on lines after the postal code.
  const city = site
    .text()
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(street.length)
    .replace(/\*/g, '')
    .replace(/LATITUDE:\s*-?\d+(?:\.\d+)?\s*LONGITUDE:\s*-?\d+(?:\.\d+)?\s*$/, '')
    .trim();
  await writeJson(location, address(street, city));
  await link('normalized_address_has_source_http_request', location, request);

  const values = new Map();
  $('.MoreDetail_ItemColASI.MoreDetail_ItemCol1').each((_, node) => {
    const key = $(node).text().trim().replace(/:\s*$/, '').trim();
    const value = $(node).next('.MoreDetail_ItemCol2').text().replace(/\s+/g, ' ').trim();
    if (key && value) {
      if (values.has(key) && values.get(key) !== value) throw Error('Conflicting permit field ' + key);
      values.set(key, value);
    }
  });
  const work = values.get('Type of Work') || '';
  const scope = $('[id*="_label_projectl"]').closest('h1').next('span').text().replace(/\s+/g, ' ');
  const category = [
    [/demolition/i, 'Demolition'],
    [/roof/i, 'Roofing'],
    [/electri/i, 'Electrical'],
    [/mechanical|hvac/i, 'MechanicalHVAC'],
    [/plumb/i, 'Plumbing'],
    [/pool|spa\b/i, 'PoolSpaInstallation'],
    [/fence/i, 'Fencing'],
    [/solar/i, 'Solar'],
    [/addition/i, 'BuildingAddition'],
    [/window|door/i, 'ExteriorOpeningsAndFinishes'],
    [/screen enclosure/i, 'ScreenEnclosure'],
    [/mobile home/i, 'MobileHomeRV'],
    [/^residential (?:construction|new)$/i, 'ResidentialConstruction'],
    [/^commercial (?:construction|new)$/i, 'CommercialConstruction'],
    [/building/i, 'GeneralBuilding'],
  ].find(([re]) => re.test(type));
  const openingWork =
    /\b(?:WINDOWS?|DOORS?)\s+REPLACEMENT\b|\bREPLACE\b.{0,48}\b(?:WINDOWS?|DOORS?)\b/i.test(scope);
  const states = {
    'Fees Pending': 'Planned',
    'Awaiting Revisions': 'Planned',
    'In Review': 'Planned',
    'Permit Issued': 'Permitted',
    Issued: 'Permitted',
    'In Progress': 'InProgress',
    'On Hold': 'OnHold',
    Withdrawn: 'Cancelled',
    Cancelled: 'Cancelled',
    Voided: 'Cancelled',
    Completed: 'Completed',
    Finaled: 'Completed',
  };
  const improvement = {
    permit_number: number,
    improvement_type: category?.[1] ?? (openingWork ? 'ExteriorOpeningsAndFinishes' : null),
    improvement_status: states[status] ?? null,
    contractor_type: null,
    completion_date: null,
  };
  if (/^(Residential|Commercial) New$/i.test(type)) improvement.improvement_action = 'New';
  else if (/demolition/i.test(type)) improvement.improvement_action = 'Remove';
  else if (/alteration/i.test(type)) improvement.improvement_action = 'Alteration';
  else if (/re-?roof|replacement/i.test(type)) improvement.improvement_action = 'Replacement';

  if (openingWork || /change[ -]?out|replacement/i.test(work))
    improvement.improvement_action = 'Replacement';
  else if (/^Addition\b/i.test(work)) improvement.improvement_action = 'Addition';
  else if (/\bNEW\s+(?:POOL|SPA)\b/i.test(scope)) improvement.improvement_action = 'New';
  if (/with Screen Roof/i.test(work) && /enclosure/i.test(scope))
    improvement.improvement_type = 'ScreenEnclosure';
  for (const [key, field] of [
    ['Inspections Outsourced', 'private_provider_inspections'],
    ['Plans Reviewed Outsourced', 'private_provider_plan_review'],
    ['Owner Builder', 'is_owner_builder'],
  ]) {
    const value = values.get(key);
    if (value === 'Yes' || value === 'No') improvement[field] = value === 'Yes';
  }
  const damage = values.get('Is this Permit for Reconstruction as a Result of Storm Damage?');
  if (/^No$/i.test(damage)) improvement.is_disaster_recovery = false;
  else if (/^(?:Yes|Hurricane\b|Tropical Storm\b)/i.test(damage))
    improvement.is_disaster_recovery = true;

  // Only use trade rows with a license and an identifiable business line.
  // The same table also lists private plan/inspection providers.
  const contractors = new Map();
  $('#tbl_licensedps td.td_child_left').each((_, column) => {
    const cell = $(column).next('td');
    const license = /\b(?:CAC|CCC|CPC|EC|CRC|RX|CGC|CBC|CFC|CMC)\d{5,10}\b/i.exec(cell.text())?.[0];
    if (!license) return;
    const lines = (cell.html() || '').split(/<br\s*\/?\s*>/i);
    const business = cheerio
      .load(lines[1] || '')
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    if (/\b(?:INC|LLC|CORP|LTD|DBA|SERVICES|COMPANY)\b/i.test(business))
      contractors.set(license, business);
  });
  if (contractors.size === 1) {
    const primary = [...contractors.keys()][0];
    improvement.contractor_type = /^CGC/i.test(primary)
      ? 'GeneralContractor'
      : /^(?:CRC|CBC)/i.test(primary)
        ? 'Builder'
        : 'Specialist';
  }

  // GetProcessingData is session-scoped and carries no permit identifier.
  // Keep issue, inspection and completion dates absent without bound evidence.
  await writeJson(stem, improvement);
  if (id) {
    await link('parcel_has_source_http_request', 'parcel', request);
    await link('parcel_has_property_improvement', 'parcel', stem);
    await link('property_has_property_improvement', 'property', stem);
  }

  async function attach(kind, data, evidence = request) {
    const name = kind + '_' + index;
    await writeJson(name, data);
    await link('property_improvement_has_' + kind, stem, name);
    await link(kind + '_has_source_http_request', name, evidence);
  }
  const params = keys.map((key) => key + '=' + encodeURIComponent(query[key][0]));
  await attach('file', {
    name: 'Pasco building permit ' + number,
    document_type: 'BuildingPermit',
    original_url: detail.url + '?' + params.join('&'),
  });
  let sequence = 0;
  for (const [license, business] of contractors) {
    const suffix = index + '_' + ++sequence;
    const company = 'company_' + suffix;
    const credential = 'license_' + suffix;
    await writeJson(company, { name: business, sunbiz_document_number: null });
    await writeJson(credential, { license_identifier: license });
    await link('property_improvement_has_contractor', stem, company);
    await link('company_has_source_http_request', company, request);
    await link('contractor_has_license', company, credential);
    await link('license_has_source_http_request', credential, request);
  }
  // The group has only one edge each for utility and structure.
  const utility = emptyUtility();
  if (values.get('Water') === 'Private Well') utility.water_source_type = 'Well';
  if (values.get('Sewer') === 'Private Septic System') utility.sewer_type = 'Septic';
  if (Number(values.get('Condensers (Qty.)')) > 0) {
    utility.hvac_condensing_unit_present = 'Yes';
    utility.hvac_equipment_component =
      Number(values.get('Air Handlers (Qty.)')) > 0 ? 'CondenserAndAirHandler' : 'Condenser';
    if (
      utility.hvac_equipment_component === 'CondenserAndAirHandler' &&
      values.get('Package Units (Qty.)') === '0' &&
      values.get('Mini-Splits') === 'No'
    ) {
      if (Number(values.get('Heat Pump(s) (Qty.)')) > 0)
        utility.hvac_system_configuration = 'HeatPumpSplit';
    }
    if (Number(values.get('Heat Pump(s) (Qty.)')) > 0) utility.heating_system_type = 'HeatPump';
    const tons = /\b(\d+(?:\.\d+)?)\s*TONS?\b/i.exec(scope);
    const kw = /\b(\d+(?:\.\d+)?)\s*KW\b/i.exec(scope);
    if (tons) utility.hvac_capacity_tons = Number(tons[1]);
    if (kw) utility.hvac_capacity_kw = Number(kw[1]);
  }
  if (Object.values(utility).some((value) => value !== null)) {
    await attach('utility', utility);
  }
  const structure = emptyStructure();
  if (values.get('Type of Residence') === 'Detached (Single Family Home)')
    structure.attachment_type = 'Detached';
  if (Number(values.get('Number of Stories')) > 0)
    structure.number_of_stories = Number(values.get('Number of Stories'));
  if (values.get('Shingle over Shingle') === 'Yes') structure.roof_material_type = 'Shingle';
  if (Object.values(structure).some((value) => value !== null)) {
    await attach('structure', structure);
  }
  await link('property_improvement_has_address', stem, location);
  await link('property_improvement_has_source_http_request', stem, request);
}
function emptyStructure() {
  return {
    architectural_style_type: null,
    attachment_type: null,
    exterior_wall_material_primary: null,
    exterior_wall_material_secondary: null,
    exterior_wall_condition: null,
    exterior_wall_insulation_type: null,
    flooring_material_primary: null,
    flooring_material_secondary: null,
    subfloor_material: null,
    flooring_condition: null,
    interior_wall_structure_material: null,
    interior_wall_surface_material_primary: null,
    interior_wall_surface_material_secondary: null,
    interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null,
    interior_wall_condition: null,
    roof_covering_material: null,
    roof_underlayment_type: null,
    roof_structure_material: null,
    roof_design_type: null,
    roof_condition: null,
    roof_age_years: null,
    gutters_material: null,
    gutters_condition: null,
    roof_material_type: null,
    foundation_type: null,
    foundation_material: null,
    foundation_waterproofing: null,
    foundation_condition: null,
    ceiling_structure_material: null,
    ceiling_surface_material: null,
    ceiling_insulation_type: null,
    ceiling_height_average: null,
    ceiling_condition: null,
    exterior_door_material: null,
    interior_door_material: null,
    window_frame_material: null,
    window_glazing_type: null,
    window_operation_type: null,
    window_screen_material: null,
    primary_framing_material: null,
    secondary_framing_material: null,
    structural_damage_indicators: null,
  };
}

function emptyUtility() {
  return {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  };
}

function address(street, locality) {
  const place = /^([A-Z][A-Z .'\-]*?),?\s+FL\s+(\d{5})(?:-(\d{4}))?$/.exec(locality);
  if (!street || !place || !/^3[34]\d{3}$/.test(place[2]))
    throw invalidSourceRecord;
  const unit =
    /(?:,?\s+)(?:(?:APT|UNIT|SUITE|STE|LOT|BLDG)\.?(?:\s+|(?=#))#?\s*|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(
      street,
    );
  if (unit) street = street.slice(0, unit.index);
  if (
    /\b(?:APT|UNIT|SUITE|STE|BLDG|LOT|UNKNOWN|UNASSIGNED|VACANT|TBD|UNDETERMINED)\b|[#;,]|\b(?:NO ADDRESS|NOT ASSIGNED|UNNAMED|NOT AVAILABLE)\b/.test(
      street,
    )
  ) {
    throw Error('Unsupported street or unit');
  }
  const tokens = street.split(' ');
  const number = tokens.shift();
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing unique street number');
  const direction = /^(?:N|E|S|W|NE|SE|NW|SW)$/;
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null;
  const post = tokens.length > 1 && direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null;
  const suffixes = {
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    STREET: 'St',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    LANE: 'Ln',
    COURT: 'Ct',
    WAY: 'Way',
    TERRACE: 'Ter',
    PLACE: 'Pl',
    HIGHWAY: 'Hwy',
    CIRCLE: 'Cir',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    LOOP: 'Loop',
    PATH: 'Path',
  };
  for (const short of Object.values(suffixes)) suffixes[short.toUpperCase()] = short;
  const suffix = suffixes[tokens[tokens.length - 1]];
  if (suffix) tokens.pop();
  const name = tokens.join(' ');
  if (
    !/[A-Z]/.test(name) ||
    (/\b(?:STREET|ROAD|DRIVE|LANE|AVENUE|CIRCLE|COURT|WAY|BOULEVARD|ST|RD|DR|LN|AVE|CIR|CT|BLVD)\s+\d+[A-Z]?$/.test(
      name,
    ) &&
      !/^(?:STATE|COUNTY|US) ROAD \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    city_name: place[1],
    state_code: 'FL',
    county_name: 'Pasco',
    country_code: 'US',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    route_number: null,
    unit_identifier: unit?.[1] || null,
  };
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
