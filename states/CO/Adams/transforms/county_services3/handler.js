const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
function street(v) {
  const words = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    PARKWAY: 'PKWY',
    STREET: 'ST',
    PLACE: 'PL',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    COURT: 'CT',
    LANE: 'LN',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  };
  return upper(v)
    .replace(/\./g, '')
    .split(' ')
    .map((s) => words[s] || s)
    .join(' ');
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const requests = new Map();
  for (const { name, request } of input.captures.captures) {
    if (requests.has(name)) throw Error('Repeated capture');
    requests.set(name, request);
    await writeJson('source_http_request_' + name.replace(/-/g, '_'), request);
  }
  async function link(type, from, to) {
    await writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  }
  async function entity(name, data, ...sources) {
    await writeJson(name, data);
    const kind = name.replace(/_\d+$/, '');
    for (const key of sources) {
      if (!requests.has(key)) throw Error('Missing ' + key);
      await link(
        kind + '_has_source_http_request',
        name,
        'source_http_request_' + key.replace(/-/g, '_'),
      );
    }
  }
  const id = requests
    .get('parcels')
    ?.multiValueQueryString?.where?.[0]?.match(/^PARCELNB='([A-Z0-9]{13})'$/)?.[1];
  if (!id) throw invalidSourceRecord;
  async function gis(layer) {
    const key = layer.toLowerCase().replace(/_/g, '-');
    const req = requests.get(key);
    const field = 'PARCELNB';
    if (
      req?.url !==
        'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/' +
          layer +
          '/FeatureServer/0/query' ||
      req.multiValueQueryString.where.join() !== field + "='" + id + "'"
    )
      throw invalidSourceRecord;
    const data = JSON.parse(await readCapture(key));
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
      throw invalidSourceRecord;
    return data.features.map(({ attributes: a, geometry }) => {
      if (
        (a[field] ?? a.parcelnb) !== id ||
        (a.PIN ?? a.pin) !== id.slice(1) ||
        (a.PARCELNB != null && a.parcelnb != null && a.PARCELNB !== a.parcelnb) ||
        (a.PIN != null && a.pin != null && a.PIN !== a.pin)
      )
        throw invalidSourceRecord;
      return { ...a, geometry };
    });
  }
  const parcels = await gis('Parcels'),
    points = await gis('Addresses');
  if (parcels.length !== 1 || points.length !== 1) throw Error('Ambiguous parcel or situs');
  const [p] = parcels,
    [point] = points;
  const account = point.Acct_Nb;
  const line = clean(
    [p.STREETNO, p.STREETDIR, p.STREETNAME, p.STREETSUF, p.STREETPOSTDIR].join(' '),
  );
  if (
    [
      ['St_Num', 'STREETNO'],
      ['St_Dir', 'STREETDIR'],
      ['St_Name', 'STREETNAME'],
      ['St_Type', 'STREETSUF'],
    ].some(([a, b]) => upper(point[a]) !== upper(p[b]))
  )
    throw Error('Situs components disagree');
  if (
    !/^R\d+$/.test(account) ||
    !/^[1-9]\d*$/.test(clean(p.STREETNO)) ||
    !/[A-Z]/.test(upper(p.STREETNAME)) ||
    !clean(p.STREETSUF) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|TBD|NO ADDRESS|UNNAMED|NOT ASSIGNED|N\/A|UNIT|APT|STE|SUITE)\b|#/.test(
      upper(line + ' ' + p.LOCCITY),
    ) ||
    (clean(p.LOCZIP) && !/^(?!00000)\d{5}(?:-?\d{4})?$/.test(clean(p.LOCZIP))) ||
    (clean(p.CONCATADDR2) &&
      upper(p.CONCATADDR2).replace(/-/g, '') !==
        clean([upper(p.LOCCITY), 'CO', clean(p.LOCZIP).replace(/-/g, '')].join(' '))) ||
    clean(p.STREETALP) ||
    clean(point.Unit) ||
    clean(point.MH_Space) ||
    street(line) !== street(p.CONCATADDR1) ||
    street(line) !== street(point.ADDR_FULL)
  )
    throw invalidSourceRecord;
  const site = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Adams',
    city_name: upper(p.LOCCITY) || null,
    postal_code: clean(p.LOCZIP).slice(0, 5) || null,
    plus_four_postal_code: clean(p.LOCZIP).replace(/-/g, '').slice(5) || null,
    street_number: clean(p.STREETNO),
    street_name: upper(p.STREETNAME),
    street_pre_directional_text: upper(p.STREETDIR) || null,
    street_post_directional_text: upper(p.STREETPOSTDIR) || null,
    street_suffix_type:
      clean(p.STREETSUF)
        .toLowerCase()
        .replace(/^./, (x) => x.toUpperCase()) || null,
    unit_identifier: null,
    route_number: null,
  };
  await entity('normalized_address', site, 'parcels', 'addresses');

  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(p.LEGAL) || null,
    subdivision: clean(p.SUBNAME) || null,
  };
  if (input.captures.request_identifier != null && input.captures.request_identifier !== id)
    throw invalidSourceRecord;

  const legal = upper(p.LEGAL);
  const { x, y } = point.geometry;
  if (!(x >= -106 && x <= -103 && y >= 39 && y <= 41))
    throw Error('Expected Colorado address point');
  await entity(
    'location',
    {
      lot: legal.match(/\bLOT[: ]+([\w-]+)/)?.[1] ?? null,
      block: legal.match(/\bBL(?:OC)?K[: ]+([\w-]+)/)?.[1] ?? null,
      township: null,
      section: null,
      range: null,
      longitude: x,
      latitude: y,
    },
    'parcels',
    'addresses',
  );
  async function attachLocation() {
    await link('property_has_location', 'property', 'location');
    await link('property_has_address', 'property', 'normalized_address');
  }

  const buildings = await gis('Property_Improvements');
  if (buildings.length > 1) throw Error('Multiple structures require separate mapping');
  if (buildings.some((b) => b.accountno !== account)) throw Error('Improvement account mismatch');
  if (
    buildings.some(
      (b) =>
        b.finbsmntsf != null && (b.bsmntsf == null || b.finbsmntsf < 0 || b.finbsmntsf > b.bsmntsf),
    )
  )
    throw Error('Conflicting basement sizes');
  const residential = buildings.filter((b) => b.proptype === 'Residential');
  if (residential.length === 1) {
    property.property_usage_type = 'Residential';
    property.build_status = 'Improved';
    if (residential[0].yrblt >= 1000) property.property_structure_built_year = residential[0].yrblt;
  }
  function structure(b) {
    const value = {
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
    const stories = b.bltasdesc?.match(/^(?:Ranch )?(\d+(?:\.5)?) Story$/i);
    if (stories) value.number_of_stories = Number(stories[1]);
    if (/^Ranch\b/i.test(b.bltasdesc)) value.architectural_style_type = 'Ranch';
    // Frame Siding does not identify the cladding or frame material.
    if (b.finbsmntsf != null && b.bsmntsf >= b.finbsmntsf) {
      value.finished_basement_area = b.finbsmntsf;
      value.unfinished_basement_area = b.bsmntsf - b.finbsmntsf;
    }
    return value;
  }
  function layout(b, space_type, idx, size_square_feet = null, is_finished = true) {
    const entry = {
      flooring_material_type: null,
      has_windows: null,
      window_design_type: null,
      window_material_type: null,
      window_treatment_type: null,
      furnished: null,
      paint_condition: null,
      flooring_wear: null,
      clutter_level: null,
      visible_damage: null,
      countertop_material: null,
      cabinet_style: null,
      fixture_finish_quality: null,
      design_style: null,
      natural_light_quality: null,
      decor_elements: null,
      pool_type: null,
      pool_equipment: null,
      spa_type: null,
      safety_features: null,
      view_type: null,
      lighting_features: null,
      condition_issues: null,
      pool_condition: null,
      pool_surface_type: null,
      pool_water_quality: null,
      space_type,
      space_type_index: String(idx),
      size_square_feet,
      is_finished,
      is_exterior: false,
    };
    if (clean(b.bldgid) && Number.isInteger(Number(b.bldgid)))
      entry.building_number = Number(b.bldgid);
    if (b.yrblt >= 1000 && ['Living Area', 'Building'].includes(space_type))
      entry.built_year = b.yrblt;
    return entry;
  }

  const sales = await gis('Property_Sales');
  const docs = sales.map((r) => r.recptno).filter(Boolean);
  if (
    new Set(docs).size !== docs.length ||
    new Set(sales.map((r) => r.OBJECTID)).size !== sales.length
  )
    throw invalidSourceRecord;
  const counts = new Map();
  if (requests.has('receptions')) {
    const lookup = JSON.parse(await readCapture('receptions'));
    const query = requests.get('receptions').multiValueQueryString;
    const where = 'recptno IN (' + docs.map((d) => "'" + d + "'").join(',') + ')';
    if (
      lookup.error ||
      lookup.exceededTransferLimit ||
      requests.get('receptions').url !== requests.get('property-sales').url ||
      query.where?.join() !== where ||
      query.groupByFieldsForStatistics?.join() !== 'recptno' ||
      query.outStatistics?.join() !==
        JSON.stringify([
          {
            statisticType: 'count',
            onStatisticField: 'parcelnb',
            outStatisticFieldName: 'parcels',
          },
        ])
    )
      throw invalidSourceRecord;
    for (const { attributes: r } of lookup.features) {
      if (
        !docs.includes(r.recptno) ||
        counts.has(r.recptno) ||
        !Number.isSafeInteger(r.parcels) ||
        r.parcels < 1
      )
        throw Error('Ambiguous reception lookup');
      counts.set(r.recptno, r.parcels);
    }
  }
  sales.sort((a, b) => b.saledt - a.saledt || b.OBJECTID - a.OBJECTID);
  async function writeSale(r, index) {
    if (
      r.accountno !== account ||
      !Number.isFinite(r.saledt) ||
      (r.salep != null && (!Number.isFinite(r.salep) || r.salep < 0)) ||
      (r.recptno && !counts.has(r.recptno))
    )
      throw Error('Unmatched sale or missing sale date');
    const value = { ownership_transfer_date: new Date(r.saledt).toISOString().slice(0, 10) };
    if (counts.get(r.recptno) === 1 && Number.isFinite(r.salep) && r.salep >= 0)
      value.purchase_price_amount = r.salep;
    const name = 'sales_history_' + (index + 1);
    await entity(name, value, 'property-sales', ...(r.recptno ? ['receptions'] : []));
    return name;
  }

  // The assessor lists individuals surname first. Preserve an explicit suffix
  // and keep ambiguous composites out of the person index.
  const parties = new Map();
  async function party(raw, source, company = false) {
    const name = upper(raw)
      .replace(/,? ATTN\b.*$/, '')
      .replace(/ AND$/, '');
    if (!name) return;
    const org = company || /\b(?:INC|LLC|LP|BANK|CORP|CORPORATION|LTD|ASSOCIATION)\b/.test(name);
    const type = org ? 'company' : 'person';
    let value;
    if (org) value = { name, sunbiz_document_number: null };
    else {
      if (
        !/^[A-Z]+(?: [A-Z]+){1,4}$/.test(name) ||
        /\b(?:AND|TRUST|ESTATE|ET AL|TRUSTEE|UNKNOWN)\b/.test(name)
      )
        return;
      const tokens = name.split(' ');
      const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[
        tokens[tokens.length - 1]
      ];
      if (suffix) tokens.pop();
      if (tokens.length < 2) return;
      const [last_name, first_name, ...middle] = tokens.map((s) => s[0] + s.slice(1).toLowerCase());
      value = {
        first_name,
        last_name,
        middle_name: middle.join(' ') || null,
        suffix_name: suffix ?? null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
    }
    if (!parties.has(name)) {
      const key = type + '_' + (parties.size + 1);
      await entity(key, value, source);
      parties.set(name, { type, key, sources: new Set([source]) });
    }
    const result = parties.get(name);
    if (!result.sources.has(source)) {
      await link(
        type + '_has_source_http_request',
        result.key,
        'source_http_request_' + source.replace(/-/g, '_'),
      );
      result.sources.add(source);
    }
    return result;
  }

  const values = await gis('Property_Values');
  if (values.length !== 1 || values[0].ACCOUNTNO !== account)
    throw Error('Ambiguous assessor account');
  const [v] = values;
  if (residential.length && (v.VACIMP === 'V' || v.ACCTTYPE !== 'Residential'))
    throw Error('Conflicting building classification');
  if (v.VACIMP === 'I') property.build_status = 'Improved';
  if (['Residential', 'Agricultural', 'Commercial', 'Industrial'].includes(v.ACCTTYPE))
    property.property_usage_type = v.ACCTTYPE;
  await entity('property', property, 'parcels', 'property-values', 'property-improvements');
  await attachLocation();
  await entity('parcel', { parcel_identifier: id }, 'parcels');
  await link('property_has_parcel', 'property', 'parcel');
  await entity('geometry', { latitude: y, longitude: x }, 'addresses');
  await link('normalized_address_has_geometry', 'normalized_address', 'geometry');
  const rings = p.geometry?.rings;
  if (rings?.length === 1) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }));
    await entity('geometry_1', { polygon }, 'parcels');
    await link('parcel_has_geometry', 'parcel', 'geometry_1');
  }
  if (v.LOTMEASURE === 'Acres' && v.LOTSIZE > 0) {
    const acre = v.LOTSIZE;
    await entity(
      'lot',
      {
        lot_size_acre: acre,
        lot_area_sqft: Math.round(acre * 43560),
        lot_type: acre <= 0.25 ? 'LessThanOrEqualToOneQuarterAcre' : 'GreaterThanOneQuarterAcre',
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      'property-values',
    );
    await link('property_has_lot', 'property', 'lot');
  }
  // Mailing information must never supply missing situs ZIPs or units.
  const mailing =
    street(p.OWNERADDRESS) === street(line) &&
    upper(p.OWNERSTATE) === 'CO' &&
    /^\d{5}(?:\d{4})?$/.test(clean(p.OWNERZIP));
  if (mailing)
    await entity(
      'normalized_address_1',
      {
        ...site,
        city_name: upper(p.OWNERCITY),
        postal_code: p.OWNERZIP.slice(0, 5),
        plus_four_postal_code: p.OWNERZIP.slice(5) || null,
      },
      'parcels',
    );
  for (const owner of new Set([p.OWNERNAME1, p.OWNERNAME2])) {
    const item = await party(owner, 'parcels');
    if (!item) continue;
    await link(item.type + '_has_property', item.key, 'property');
    if (mailing) await link(item.type + '_has_mailing_address', item.key, 'normalized_address_1');
  }
  if (buildings.length === 1) {
    const b = buildings[0];
    await entity('structure', structure(b), 'property-improvements');
    await link('property_has_structure', 'property', 'structure');
    let index = 0;
    async function space(type, n, size, finished) {
      const key = 'layout_' + ++index;
      await entity(key, layout(b, type, n, size, finished), 'property-improvements');
      await link('property_has_layout', 'property', key);
      await link('layout_has_structure', key, 'structure');
    }
    if (b.sf > 0)
      await space(b.proptype === 'Residential' ? 'Living Area' : 'Building', 1, b.sf, true);
    if (Number.isInteger(b.bedrooms) && b.bedrooms <= 100)
      for (let j = 1; j <= b.bedrooms; j++) await space('Bedroom', j);
    if (b.baths <= 100 && [0, 0.5].includes(b.baths % 1)) {
      for (let j = 1; j <= b.baths; j++) await space('Full Bathroom', j);
      if (b.baths % 1) await space('Half Bathroom / Powder Room', 1);
    }
    // The schema requires a finished flag. Reconcile a partial basement
    // in the structure and avoid classifying unknown finishes.
    if (b.bsmntsf > 0 && b.finbsmntsf != null && b.finbsmntsf <= b.bsmntsf) {
      if (b.finbsmntsf > 0) await space('Basement', 1, b.finbsmntsf, true);
      if (b.finbsmntsf < b.bsmntsf)
        await space('Basement', b.finbsmntsf > 0 ? 2 : 1, b.bsmntsf - b.finbsmntsf, false);
    }
    // Garage square footage alone does not identify a finish state.
  }
  for (const [i, r] of sales.entries()) {
    const sale = await writeSale(r, i);
    await link('property_has_sales_history', 'property', sale);
    const deed = {};
    const kind = {
      WD: 'Warranty Deed',
      SWD: 'Special Warranty Deed',
      QC: 'Quitclaim Deed',
      QCD: 'Quitclaim Deed',
      PTD: "Trustee's Deed",
    }[r.deedtype];
    if (kind) deed.deed_type = kind;
    if (r.recptno) deed.instrument_number = r.recptno;
    if (r.book) deed.book = r.book;
    if (r.page) deed.page = r.page;
    if (Object.keys(deed).length) {
      const key = 'deed_' + (i + 1);
      await entity(key, deed, 'property-sales');
      await link('sales_history_has_deed', sale, key);
    }
    const related = new Set();
    for (const raw of [r.grantor, r.grantee]) {
      const label = upper(raw)
        .replace(/,? ATTN\b.*$/, '')
        .replace(/ AND$/, '');
      // Preserve internal conjunctions in company names.
      const tokens = /\b(?:LLC|LP|INC|CORPORATION)\b/.test(label)
        ? label.replace(/\b(LLC|LP|INC|CORPORATION) AND /g, '$1|').split('|')
        : label.split(/ AND,? /);
      for (const token of tokens) {
        // Avoid assigning first and last names to an unconfirmed compound surname.
        if (
          /^[A-Z]+ [A-Z]+ [A-Z]{2,}$/.test(token) &&
          !parties.has(token) &&
          !/\b(?:LLC|INC|BANK|CORPORATION|JR|SR|III)$/.test(token)
        )
          continue;
        const item = await party(token, 'property-sales');
        if (!item || related.has(item.key)) continue;
        related.add(item.key);
        await link('sales_history_has_' + item.type, sale, item.key);
      }
    }
  }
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
