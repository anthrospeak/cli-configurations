import * as cheerio from 'cheerio';
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (v) => clean(v).toUpperCase();
const street = (v) => upper(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');
function address(site, city, zip, state = 'CO', county = 'Arapahoe') {
  const parts = street(site).split(' ');
  const number = parts.shift();
  const unit = parts.at(-1)?.startsWith('#') ? parts.pop().slice(1) : null;
  const dir = /^(?:N|E|S|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1));
  if (suffix) parts.pop();
  const postal = clean(zip).match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !city ||
    !parts.length ||
    parts.some((v) => dir.test(v) || v.includes('#')) ||
    !postal
  )
    throw Error('Ambiguous street address');
  return {
    country_code: 'US',
    state_code: state,
    ...(county ? { county_name: county } : {}),
    city_name: upper(city),
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  };
}
function amount(s) {
  const v = clean(s).replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(v)) throw Error('Unexpected number ' + s);
  return Number(v);
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const requests = new Map();
  let seq = 0;
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  }
  for (const c of captures) {
    if (requests.has(c.name)) throw Error('Duplicate source');
    const key = 'source_http_request_' + requests.size;
    await writeJson(key, c.request);
    requests.set(c.name, key);
  }
  async function entity(type, name, data, ...keys) {
    await writeJson(name, data);
    for (const key of keys) {
      if (!requests.has(key)) throw Error('Missing source ' + key);
      await link(type + '_has_source_http_request', name, requests.get(key));
    }
  }
  const request = (key) => captures.find((c) => c.name === key)?.request;
  const $ = cheerio.load(await readCapture('card'));
  const field = (k) => clean($('#ucParcelHeader_lbl' + k + 'Txt').text());
  const id = field('Ain'),
    pin = field('Pin'),
    site = street(field('SitusAddress')),
    city = upper(field('SitusCity')),
    legal = field('LegalDesc');
  const gis = JSON.parse(await readCapture('gis'));
  const feature = gis.features?.[0],
    row = feature?.attributes;
  if (
    !/^\d{4}-\d{2}-\d-\d{2}-\d{3}$/.test(id) ||
    !/^03\d{7}$/.test(pin) ||
    request('card')?.url !== 'https://parcelsearch.arapahoegov.com/PPINum.aspx' ||
    request('card').multiValueQueryString?.PPINum?.[0] !== id ||
    request('gis')?.url !==
      'https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query' ||
    request('gis').multiValueQueryString?.where?.[0] !==
      "countyFips='005' AND UPPER(situsAdd)='" +
        upper(field('SitusAddress')).replace(/'/g, "''") +
        "'" ||
    [input.parcel?.parcel_identifier, input.parcel_id, input.captures.request_identifier].some(
      (v) => v != null && v !== id,
    ) ||
    gis.error ||
    gis.exceededTransferLimit ||
    gis.features?.length !== 1 ||
    row?.countyFips !== '005' ||
    row.parcel_id !== id ||
    street(row.situsAdd) !== site ||
    upper(row.sitAddCty) !== city
  )
    throw Error('Parcel or situs mismatch');
  const normalized = address(site, city, row.sitAddZip);
  await entity('normalized_address', 'normalized_address', normalized, 'card', 'gis');
  return {
    $,
    field,
    id,
    pin,
    site,
    city,
    legal,
    row,
    feature,
    normalized,
    entity,
    link,
    request,
    readCapture,
    captures,
    requests,
  };
}

function table($, selector) {
  const rows = [];
  $(selector)
    .first()
    .closest('table')
    .find('tr')
    .each((_, tr) => {
      const cells = [];
      $(tr)
        .children('td')
        .each((_, td) => cells.push(clean($(td).text())));
      if (cells.some(Boolean)) rows.push(cells);
    });
  return rows;
}
async function property(c) {
  const { $, row, legal, field, link, entity, id } = c;
  const buildings = [];
  for (const [_, number, key, value] of table($, '[id*="rptrResdBuild_lblQualityGradeTitle_"]')) {
    if (number) buildings.push({ number: amount(number) });
    if (key && buildings.length) buildings.at(-1)[key] = value;
  }
  const data = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  };
  if (row.subName) data.subdivision = clean(row.subName);
  if (row.zoningCode) data.zoning = clean(row.zoningCode);
  if (field('OwnershipType') === 'Fee Simple Ownership') data.ownership_estate_type = 'FeeSimple';
  if (row.landUseDsc === 'Single Family') data.property_usage_type = 'Residential';
  if (buildings.length) data.build_status = 'Improved';
  if (buildings.length === 1 && /^\d{4}$/.test(buildings[0]['Year Built']))
    data.property_structure_built_year = Number(buildings[0]['Year Built']);
  await entity('property', 'property', data, 'card', 'gis');
  return buildings;
}

function permitDate(ms) {
  if (!Number.isSafeInteger(ms)) throw Error('Invalid permit date');
  return new Date(ms).toISOString().slice(0, 10);
}
export async function handler(args) {
  const c = await context(args);
  const { entity, link, city, site, id, readCapture } = c;
  const data = JSON.parse(await readCapture('permits'));
  if (city !== 'AURORA' || data.error || data.exceededTransferLimit || !data.features?.length)
    throw Error('Incomplete Aurora permit result');
  const permits = data.features.map((f) => f.attributes);
  const seen = new Set();
  for (const p of permits) {
    if (
      street(p.Address) !== site ||
      p.FolderGroupDesc !== 'Building' ||
      !p.Permit_ ||
      seen.has(p.Permit_) ||
      p.PropertyRSN !== permits[0].PropertyRSN ||
      (p.PropertyRoll && p.PropertyRoll.trim() !== id)
    )
      throw Error('Ambiguous permit or collateral');
    seen.add(p.Permit_);
  }
  await property(c);
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'card', 'gis');
  permits.sort((a, b) => b.IssueDate - a.IssueDate);
  for (const [i, p] of permits.entries()) {
    const key = 'property_improvement_' + i;
    const description = upper(p.SubDesc + ' ' + p.FolderDescription);
    const roof = /\bROOFING|REROOF/.test(description);
    const dwelling =
      p.FolderDesc === 'Permit from Residential Master' && p.SubDesc === 'Single-Family Detached';
    const type = roof
      ? 'Roofing'
      : dwelling
        ? 'ResidentialConstruction'
        : /PLUMBING|WATER HEATER/.test(description)
          ? 'Plumbing'
          : /MECHANICAL|HVAC|FURNACE/.test(description)
            ? 'MechanicalHVAC'
            : /SOLAR/.test(description)
              ? 'Solar'
              : /ELECTRICAL/.test(description)
                ? 'Electrical'
                : 'GeneralBuilding';
    const permit = {
      permit_number: p.Permit_,
      permit_issue_date: permitDate(p.IssueDate),
      improvement_type: type,
      improvement_status: 'Permitted',
      completion_date: null,
      contractor_type: null,
      improvement_action: dwelling
        ? 'New'
        : /REPLACE|T\/O .*REROOF/.test(description)
          ? 'Replacement'
          : /REPAIR/.test(description)
            ? 'Repair'
            : null,
    };
    if (p.InDate) permit.application_received_date = permitDate(p.InDate);
    await entity('property_improvement', key, permit, 'permits');
    await link('property_has_property_improvement', 'property', key);
    // Only one direct address and parcel link is available. Use the latest
    // issue after checking every row against the unique GIS situs.
    if (i === 0) {
      await link('parcel_has_property_improvement', 'parcel', key);
      await link('property_improvement_has_address', key, 'normalized_address');
    }
    const tons = description.match(/\b(\d+(?:\.\d+)?) TONS? AC\b/);
    if (type === 'MechanicalHVAC' && tons) {
      await entity(
        'utility',
        'utility_' + i,
        {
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
          hvac_capacity_tons: Number(tons[1]),
        },
        'permits',
      );
      await link('property_improvement_has_utility', key, 'utility_' + i);
    }
    if (dwelling) {
      await entity(
        'structure',
        'structure_' + i,
        {
          architectural_style_type: null,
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
          attachment_type: 'Detached',
        },
        'permits',
      );
      await link('property_improvement_has_structure', key, 'structure_' + i);
    }
  }
}
