const modules = {
  summary: '471',
  legal: '587',
  transfers: '588',
  values: '606',
  land: '478',
  improvements: '477',
  commercial: '589',
  construction: '632',
  floors: '633',
  features: '611',
  additions: '609',
  rooms: '665',
};
const columns = {
  legal: 'Description',
  transfers: 'DocNum|pxfer_date|owner1|Grantee',
  values: 'EffectiveYear|valuation_comment|land_market_val|imp_val|TotalValue',
  land: 'Land Type|Acres|Appr Value',
  improvements: 'Bldg|Line|Code|Description|Year|Length|Width|Units|Unit Type',
  commercial: 'extension|Code|Description|Gross',
  construction: 'extension|Construction|Description|Code|Gross|Finished',
  floors: 'extension|Story|Description|Gross',
  features: 'Story|Attribute|Detail',
  additions: 'Code|Description|Size|Construction',
  rooms:
    'floor_key|construction_type_desc|lr_count|dr_count|gr_count|kit_count|den_count|br_count|full_bath|half_bath|other_rooms_count|base_area|finish_living_area',
};
const clean = (x) => (typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : '');
const placeholder =
  /\b(?:N\/?A|NONE|NULL|TBD|TBA|UNKNOWN|UNK|UNASSIGNED|NOT KNOWN|PLACEHOLDER|NO SITE|NO STREET|NO NUMBER|UNDEVELOPED|UNAVAILABLE|UNDETERMINED|VACANT|UNNAMED|MULTIPLE|VARIOUS|TEST|TEMPORARY|REDACTED|PENDING|INVALID|NOT (?:ASSIGNED|AVAILABLE)|NO (?:ADDRESS|SITUS|STREET)|BOX|X{2,})\b/;
const suffix = {
  DR: 'Dr',
  ST: 'St',
  AVE: 'Ave',
  RD: 'Rd',
  WAY: 'Way',
  PL: 'Pl',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  LOOP: 'Loop',
  BLVD: 'Blvd',
  PLZ: 'Plz',
  TER: 'Ter',
  TRL: 'Trl',
  PKWY: 'Pkwy',
  PASS: 'Pass',
  PATH: 'Path',
  DRIVE: 'Dr',
  STREET: 'St',
  ROAD: 'Rd',
  AVENUE: 'Ave',
  COURT: 'Ct',
  LANE: 'Ln',
};
function site(line, city = null, zip = null, plus = null) {
  const x = clean(line);
  const m =
    /^([1-9]\d{0,5}) (.+?)(?: (?:APT|UNIT|SPACE|STE|SUITE|#) *([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(x);
  if (
    !m ||
    placeholder.test(x) ||
    /^9{5,}$/.test(m[1]) ||
    /\b(?:APT|UNIT|SPACE|STE|SUITE|BLDG|LOT|PMB)\b/.test(m[2]) ||
    (m[3] && /^(?:0+|APT|UNIT|SPACE|STE|SUITE)$/.test(m[3]))
  )
    throw invalidSourceRecord;
  const parts = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null;
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null;
  const route = /^(?:US )?HWY ([1-9]\d*)$/.exec(parts.join(' '));
  const type = route ? null : suffix[parts.pop()];
  const name = parts.join(' ');
  if (
    (!route && !type) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    throw Error('Unsupported street');
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    route_number: route?.[1] ?? null,
    unit_identifier: m[3] ?? null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus,
    state_code: 'ID',
    county_name: 'Canyon',
    country_code: 'US',
  };
}
const origin = 'https://id-canyon.publicaccessnow.com';
const pinPattern = /^(?!00000000)\d{8}[ A-Z]\d$/;
function account(pin) {
  if (typeof pin !== 'string' || !pinPattern.test(pin)) throw invalidSourceRecord;
  return 'R' + pin.replace(' ', '0');
}
function request(name, pin, building) {
  const summary = name === 'summary';
  return {
    url:
      origin +
      '/API/' +
      (summary ? 'AccountSummary/AccountSummary' : 'DataDisplay/DataSources') +
      '/GetData',
    method: 'GET',
    headers: { ModuleId: modules[name], TabId: building ? '105' : '39' },
    multiValueQueryString: summary
      ? { p: [pin] }
      : {
          p: [pin],
          itemsPerPage: ['500'],
          page: ['1'],
          ...(building ? { a: [''], e: [building] } : {}),
        },
  };
}
function parse(data, name, pin) {
  if (name === 'summary') {
    const fields = {};
    for (const g of data.summaryData)
      for (const c of g.columnData) {
        const key = c.name.text;
        if (Object.hasOwn(fields, key)) throw Error('Duplicate summary field');
        fields[key] = c.value.text;
      }
    if (fields['Parcel ID'] !== pin) throw invalidSourceRecord;
    site(fields['Property Address']);
    return fields;
  }
  const cols = data.headers.map((h) => h.column);
  const rows = data.groups.flatMap((g) => {
    if (g.groups?.length) throw Error('Unexpected nested data');
    return g.rows.map((r) => {
      const row = {};
      for (const c of r.values) {
        if (
          !cols.includes(c.column) ||
          Object.hasOwn(row, c.column) ||
          (c.isReplacedWithCustomValue && !['n/a', 'N/A', ''].includes(c.value))
        )
          throw invalidSourceRecord;
        if (
          c.hyperlink &&
          /[?&]p=/.test(c.hyperlink) &&
          decodeURIComponent(c.hyperlink.split(/[?&]p=/)[1].split('&')[0]) !== pin
        )
          throw invalidSourceRecord;
        if (
          name === 'improvements' &&
          c.column === 'Bldg' &&
          c.hyperlink !==
            '/Assessor/PropertySearch/Detail/BuildingDetail.aspx?p=' + pin + '&a=&e=' + c.value
        )
          throw invalidSourceRecord;
        row[c.column] = c.isReplacedWithCustomValue ? null : c.value;
      }
      if (Object.keys(row).length !== cols.length) throw invalidSourceRecord;
      return row;
    });
  });
  if (rows.length !== data.totalItems || cols.join('|') !== columns[name])
    throw invalidSourceRecord;
  return rows;
}

const detailNames = ['features', 'additions', 'rooms'];
function buildings(rows) {
  const ids = [...new Set(rows.map((r) => r.Bldg))];
  if (ids.some((id) => typeof id !== 'string' || !/^R[0-9]{2}$/.test(id)))
    throw invalidSourceRecord;
  return ids;
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    pin = captures[0]?.request?.multiValueQueryString?.p?.[0],
    id = account(pin);
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to });
  async function emit(type, key, value, ...sources) {
    await writeJson(key, value);
    for (const name of sources)
      await link(type + '_has_source_http_request', key, 'req_' + name.replace('-', '_'));
  }
  const data = {};
  async function consume(name, building) {
    const key = building ? name + '-' + building.toLowerCase() : name;
    const capture = captures[Object.keys(data).length];
    const req = capture?.request,
      expected = request(name, pin, building);
    const q = req?.multiValueQueryString,
      want = expected.multiValueQueryString;
    if (
      capture?.name !== key ||
      req.url !== expected.url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(want).length ||
      Object.keys(want).some((k) => JSON.stringify(q[k]) !== JSON.stringify(want[k]))
    )
      throw invalidSourceRecord;
    data[key] = parse(JSON.parse(await readCapture(key)), name, pin);
    await writeJson('req_' + key.replace('-', '_'), req);
    await link(
      'source_http_request_has_source_document',
      'req_' + key.replace('-', '_'),
      input.capture_documents[key],
    );
  }
  for (const name of Object.keys(modules)) if (!detailNames.includes(name)) await consume(name);
  for (const b of buildings(data.improvements)) for (const name of detailNames) await consume(name, b);
  if (captures.length !== Object.keys(data).length) throw invalidSourceRecord;
  const s = data.summary;
  const address = site(s['Property Address']);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const use = clean(s['Property Class']);
  if (/\b(?:RES|RESIDENTIAL)\b/.test(use)) property.property_usage_type = 'Residential';
  else if (/\b(?:COMM|COMMERCIAL)\b/.test(use)) property.property_usage_type = 'Commercial';
  const original_url = origin + '/Assessor/PropertySearch/Detail.aspx?p=' + encodeURIComponent(pin);
  await emit('normalized_address', 'address', address, 'summary');
  const raw = data.legal.map((r) => r.Description);
  if (raw.some((v) => typeof v !== 'string' || !v.trim())) throw Error('Invalid legal description');
  const description = raw.join('').trim();
  const parts = /^(\d{2})-(\d+[NS])-(\d+[EW])\b/.exec(description);
  const lot = /\b(?:LOT|LT) ([A-Z0-9-]+)\b/.exec(description);
  const block = /\bBLK ([A-Z0-9-]+)\b/.exec(description);
  const loc = {
    section: parts?.[1] ?? null,
    township: parts?.[2] ?? null,
    range: parts?.[3] ?? null,
    block: block?.[1] ?? null,
    lot: lot && !/\b(?:IN (?:LOT|LT)|LOTS|LTS)\b/.test(description) ? lot[1] : null,
    latitude: null,
    longitude: null,
  };
  property.property_legal_description_text = description || null;
  // The assessor reserves a fixed-width 20-character field after the section and quarter.
  const sub = raw[0]?.slice(13, 33).trim();
  if (
    parts &&
    sub &&
    /^\d{2}-\d[NS]-\d[EW] [NS][EW]  /.test(description) &&
    /\b(?:BLK|LT|LOT)\b/.test(description) &&
    !/^TX\b/.test(sub)
  )
    property.subdivision = sub;
  await emit('location', 'location', loc, 'legal');
  function amount(v) {
    if (typeof v !== 'string' || !/^\d+(?:\.0+)?$/.test(v) || !Number.isSafeInteger(Number(v)))
      throw Error('Invalid valuation');
    return Number(v);
  }
  function year(v) {
    if (!/^(19|20)\d{2}$/.test(v)) throw Error('Invalid tax year');
    return Number(v);
  }
  function valuation(r) {
    const land = amount(r.land_market_val),
      building = amount(r.imp_val),
      total = amount(r.TotalValue);
    if (land + building !== total) throw Error('Conflicting assessment total');
    return {
      tax_year: year(r.EffectiveYear),
      property_land_amount: land,
      property_building_amount: building,
      property_assessed_value_amount: total,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
  }
  const ids = buildings(data.improvements);
  const dwellings = data.improvements.filter((r) => r.Code === 'DWELL');
  const sources = ['summary', 'legal'];
  if (data.commercial.length || data.floors.length || dwellings.length > 1)
    throw Error('Commercial or multiple dwelling assessment needs review');
  const dwelling = dwellings[0];
  const fid = dwelling?.Bldg.toLowerCase();
  const specs = data['features-' + fid] || [],
    rooms = data['rooms-' + fid] || [];
  function attr(key) {
    const values = [...new Set(specs.filter((r) => r.Attribute === key).map((r) => r.Detail))];
    if (values.length > 1) throw Error('Contradictory ' + key);
    return values[0];
  }
  if (dwelling) {
    if (/^Single family(?: - Owner)?$/.test(attr('Occupancy')))
      Object.assign(property, {
        property_type: 'SingleFamily',
        property_usage_type: 'Residential',
        number_of_units: 1,
        number_of_units_type: 'One',
      });
    if (/^(?:18|19|20)\d{2}$/.test(dwelling.Year))
      property.property_structure_built_year = Number(dwelling.Year);
    if (dwelling['Unit Type'] === 'Fin SF' && /^[1-9]\d+$/.test(dwelling.Units))
      property.livable_floor_area = dwelling.Units;
    sources.push('improvements', 'features-' + fid);
  }
  await emit('property', 'property', property, ...sources);
  await link('property_has_location', 'property', 'location');
  await link('property_has_address', 'property', 'address');
  async function add(type, value, ...keys) {
    await emit(type, type, value, ...keys);
    await link('property_has_' + type, 'property', type);
  }
  await add('parcel', { parcel_identifier: id }, 'summary');
  // A party field may be truncated or combine several people. Retain only clearly named companies.
  const business = (name) =>
    typeof name === 'string' &&
    /\b(?:LLC|INC|CORP|LLP|LTD|BANK)\.?$/.test(name) &&
    !/[;&,\/]|\b(?:TRUST|DBA|ET AL)\b/.test(name) &&
    !placeholder.test(name);
  if (business(s.Owner)) {
    await emit('company', 'owner', { name: s.Owner, sunbiz_document_number: null }, 'summary');
    await link('company_has_property', 'owner', 'property');
  }
  const blank = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]));
  const acres = Number(s['Deeded Acres']);
  if (acres > 0 && Number.isFinite(acres)) {
    const sum = data.land.reduce((sum, r) => sum + Number(r.Acres), 0);
    if (data.land.length && Math.abs(sum - acres) > 0.0001) throw Error('Conflicting land areas');
    const lotValue = {
      ...blank(
        'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
      ),
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    };
    const paving = data.improvements.filter((r) => r.Code === 'PAV' && r['Unit Type'] === 'SF');
    if (paving.length) lotValue.paving_area_sqft = paving.reduce((n, r) => n + amount(r.Units), 0);
    await add('lot', lotValue, 'summary', 'land', ...(paving.length ? ['improvements'] : []));
  }
  const utility = blank(
    'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
  );
  const solar =
    data.improvements.some((r) => r.Code === 'Solar Panels') ||
    specs.some((r) => r.Attribute === 'Feature' && r.Detail === 'Solar panel');
  if (solar) utility.solar_panel_present = true;
  if (attr('A/C') === 'Central air') utility.cooling_system_type = 'CentralAir';
  utility.heating_system_type =
    {
      'Central Warm Air': 'Central',
      'Forced hot air-elec': 'Electric',
      'Forced hot air-gas': 'Gas',
      'Heat Pump': 'HeatPump',
    }[attr('Heating')] ?? null;
  if (solar || utility.cooling_system_type || utility.heating_system_type)
    await add('utility', utility, 'improvements', ...(fid ? ['features-' + fid] : []));
  if (dwelling) {
    const structure = blank(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    );
    const stories = attr('Stories');
    if (stories != null && Number(stories) > 0) structure.number_of_stories = Number(stories);
    const shape = attr('Roof Structure');
    if (['Hip', 'Gable', 'Flat', 'Mansard', 'Gambrel', 'Shed'].includes(shape))
      structure.roof_design_type = shape;
    if (shape === 'Gable-Hip') structure.roof_design_type = 'Combination';
    if (/^Comp sh\b/.test(attr('Roof Cover'))) structure.roof_material_type = 'Composition';
    const exterior = specs.filter((r) =>
      /^Exterior Wall(?:\s+\((?:[6-9]\d|100)%\))?$/.test(r.Attribute),
    );
    if (exterior.length && exterior.every((r) => r.Detail === exterior[0].Detail))
      structure.exterior_wall_material_primary =
        {
          'Vinyl siding': 'Vinyl Siding',
          'Cement fiber siding': 'Fiber Cement Siding',
          'Wood siding': 'Wood Siding',
          Stucco: 'Stucco',
          Brick: 'Brick',
        }[exterior[0].Detail] ?? null;
    const interior = specs.filter((r) => r.Attribute === 'Interior Wall');
    if (interior.length && interior.every((r) => r.Detail === 'Drywall'))
      structure.interior_wall_surface_material_primary = 'Drywall';
    const floors = data.construction.filter(
      (r) => r.extension === dwelling.Bldg && r.Description === 'Floor Level',
    );
    if (floors.length && floors.every((r) => r.Construction === 'Wood frame w/sheathing'))
      structure.primary_framing_material = 'Wood Frame';
    let total = 0,
      upper = 0;
    const levels = new Set();
    for (const [i, f] of floors.entries()) {
      const level = Number(f.Code),
        gross = amount(f.Gross.replace(/,/g, '')),
        finished = amount(f.Finished.replace(/,/g, ''));
      const matches = rooms.filter((r) => r.floor_key === f.Code);
      if (
        !(level >= 1) ||
        levels.has(level) ||
        finished > gross ||
        matches.length !== 1 ||
        amount(matches[0].base_area) !== gross ||
        amount(matches[0].finish_living_area) !== finished
      )
        throw invalidSourceRecord;
      levels.add(level);
      total += finished;
      if (level === 1) structure.finished_base_area = finished;
      else upper += finished;
      // A floor's own finished area supports a floor entity. Room counts do not establish finishes.
      if (!gross || finished !== gross) continue;
      const layout = {
        ...blank(
          'space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality',
        ),
        space_type: 'Floor',
        space_type_index: String(i + 1),
        building_number: Number(fid.slice(1)),
        size_square_feet: gross,
        livable_area_sq_ft: finished,
        is_exterior: false,
        is_finished: true,
      };
      if (Number.isInteger(level))
        layout.floor_level = ['1st Floor', '2nd Floor', '3rd Floor', '4th Floor'][level - 1] ?? null;
      if (Number.isInteger(level)) layout.story_type = 'Full';
      else if (Number(stories) % 1 === 0.5) layout.story_type = 'Half Story';
      else if (Number(stories) % 1 === 0.75) layout.story_type = 'Three-Quarter Story';
      await emit('layout', 'floor_' + i, layout, 'construction', 'rooms-' + fid, 'features-' + fid);
      await link('property_has_layout', 'property', 'floor_' + i);
    }
    if (floors.length && property.livable_floor_area && total !== Number(property.livable_floor_area))
      throw Error('Inconsistent dwelling area');
    if (upper) structure.finished_upper_story_area = upper;
    await add('structure', structure, 'features-' + fid, 'construction', 'rooms-' + fid);
  }
  for (const b of ids) {
    const detail = original_url + '&a=&e=' + encodeURIComponent(b);
    const key = 'building_' + b.toLowerCase();
    await emit(
      'file',
      key,
      {
        name: 'Canyon ' + id + ' building ' + b,
        original_url: detail.replace('/Detail.aspx', '/Detail/BuildingDetail.aspx'),
      },
      'improvements',
      ...detailNames.map((k) => k + '-' + b.toLowerCase()),
    );
    await link('property_has_file', 'property', key);
  }
  for (const [i, r] of data.values.entries()) {
    await emit('tax', 'tax_' + i, valuation(r), 'values');
    await link('property_has_tax', 'property', 'tax_' + i);
  }

  // Same-day transfers share a date entity. Each source row keeps its own instrument file.
  const docs = new Map();
  for (const [i, r] of data.transfers.entries()) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) 12:00:00 AM$/.exec(r.pxfer_date);
    if (!m) throw Error('Missing transfer date');
    const day = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
    if (day <= '1900-01-01' || day >= '2100-01-01' || new Date(day).toISOString().slice(0, 10) !== day)
      throw invalidSourceRecord;
    const doc = r.DocNum;
    if (
      typeof doc !== 'string' ||
      !/^[A-Z\d-]+$/.test(doc) ||
      /^0+$/.test(doc) ||
      (docs.has(doc) && docs.get(doc) !== day)
    )
      throw Error('Missing or conflicting transfer instrument');
    docs.set(doc, day);
    const sale = 'sale_' + i,
      file = 'file_' + i;
    await emit('sales_history', sale, { ownership_transfer_date: day }, 'transfers');
    const name = 'Canyon ' + id + ' transfer ' + (i + 1) + ' on ' + day + ' instrument ' + doc;
    await emit('file', file, { name, original_url }, 'transfers');
    await link('property_has_file', 'property', file);
    await link('property_has_sales_history', 'property', sale);
    await emit('deed', 'deed_' + i, { instrument_number: doc }, 'transfers');
    await link('sales_history_has_deed', sale, 'deed_' + i);
    await link('deed_has_file', 'deed_' + i, file);
    if (business(r.Grantee)) {
      await emit(
        'company',
        'buyer_' + i,
        { name: r.Grantee, sunbiz_document_number: null },
        'transfers',
      );
      await link('sales_history_has_company', sale, 'buyer_' + i);
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
