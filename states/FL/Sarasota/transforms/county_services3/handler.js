const url =
  'https://services3.arcgis.com/icrWMv7eBkctFu1f/arcgis/rest/services/ParcelProperty_Scpao/FeatureServer/0/query';
const fields =
  'ID,STATUS_CODE,NAME1,NAME_ADD2,NAME_ADD3,LOCN,LOCN_SUFFIX,LOCD,LOCS,LOCT,LOCD_SUFFIX,UNIT,LOCCITY,LOCSTATE,LOCZIP,FULLADDRESS,STCD,MUNICIPALITY,SECT,TWSP,RANG,BLOCK,LOT,ZONING,SALE_AMT,SALE_DATE,OR_BOOK,OR_PAGE,LEGALREFER,POOL,LIVING,BEDR,BATH,LIVUNITS,YRBL,LEGAL1,LEGAL2,LEGAL3,LEGAL4,LSQFT,MeasuredAcreage';
const where = (id) => "ID='" + id + "'";
function check(ok, reason) {
  if (!ok) throw Error(reason);
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const bad =
  /\b(?:UNKNOWN|NOT ASSIGNED|NOT AVAILABLE|UNASSIGNED|UNDETERMINED|NO STREET|NO PHYSICAL ADDRESS|NOT APPLICABLE|UNDEVELOPED|PLACEHOLDER|TBA|PENDING|WITHHELD|ADDRESS NOT|NOT PROVIDED|NA|UNAVAILABLE|TBD|VACANT|NO ADDRESS|NO SITUS|NO NAME|UNNAMED|REDACTED|CONFIDENTIAL|NULL|NONE|N\/A)\b/;
function parcelId(x) {
  check(
    typeof x === 'string' && /^(?!0{10})\d{10}$/.test(x),
    'Expected a ten-digit Sarasota parcel ID string',
  );
  return x;
}
function query(id) {
  return {
    where: [where(id)],
    outFields: [fields],
    returnGeometry: ['false'],
    f: ['json'],
  };
}
function feature(data) {
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      Array.isArray(data.features) &&
      data.features.length === 1,
    'Expected one complete GIS feature',
  );
  const r = data.features[0].attributes;
  check(
    r && fields.split(',').every((k) => Object.hasOwn(r, k)),
    'Incomplete GIS fields',
  );
  return r;
}
function address(number, pre, name, suffix, post, unit, city, zip) {
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      /[A-Z]/.test(name) &&
      !bad.test(name) &&
      !/\b(?:P\.? ?O\.? BOX|POST OFFICE BOX|APT|UNIT|STE)\b|#/.test(name) &&
      !bad.test(city) &&
      /^[A-Z][A-Z '-]*$/.test(city),
    'Missing or invalid property address',
  );
  check(
    !unit ||
      (/^[A-Z0-9][A-Z0-9-]*$/.test(unit) &&
        !bad.test(unit) &&
        !/^0+$/.test(unit)),
    'Invalid unit',
  );
  check(
    [pre, post].every((x) => !x || /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(x)),
    'Ambiguous direction',
  );
  check(
    zip === null || /^34\d{3}$/.test(zip),
    'Missing or invalid physical ZIP',
  );
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix
      ? suffix[0] + suffix.slice(1).toLowerCase()
      : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    state_code: 'FL',
    county_name: 'Sarasota',
    postal_code: zip,
    plus_four_postal_code: null,
    country_code: 'US',
  };
}
function read(r) {
  const id = parcelId(r.ID);
  check(
    r.STATUS_CODE === 0 && r.LOCSTATE === 'FL',
    'Expected active Florida parcel',
  );
  const parts = [
    r.LOCN,
    r.LOCN_SUFFIX,
    r.LOCD,
    r.LOCS,
    r.LOCT,
    r.LOCD_SUFFIX,
    r.UNIT,
  ]
    .map(clean)
    .filter(Boolean);
  const full =
    parts.join(' ') +
    (clean(r.UNIT) ? ',' : '') +
    ' ' +
    clean(r.LOCCITY) +
    ' FL, ' +
    clean(r.LOCZIP);
  check(clean(r.FULLADDRESS) === full, 'Conflicting full situs address');
  const site = address(
    clean(r.LOCN) + clean(r.LOCN_SUFFIX),
    clean(r.LOCD),
    clean(r.LOCS),
    clean(r.LOCT),
    clean(r.LOCD_SUFFIX),
    clean(r.UNIT),
    clean(r.LOCCITY),
    clean(r.LOCZIP),
  );
  return { id, site };
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
  const request = captures[0]?.request;
  check(
    captures.length === 1 &&
      captures[0].name === 'record' &&
      request.method === 'GET' &&
      request.url === url &&
      input.capture_documents.record,
    'Missing Sarasota capture',
  );
  const r = feature(JSON.parse(await readCapture('record')));
  const { id, site } = read(r);
  const expected = query(id),
    actual = request.multiValueQueryString;
  check(
    Object.keys(actual).length === Object.keys(expected).length &&
      Object.entries(expected).every(
        ([key, value]) => JSON.stringify(actual[key]) === JSON.stringify(value),
      ),
    'Evidence does not match request',
  );
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  async function emit(type, data, key = type) {
    await writeJson(key, data);
    await link(type + '_has_source_http_request', key, 'source_http_request');
    return key;
  }
  await writeJson('source_http_request', request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.record,
  );
  const original_url =
    url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27'),
      )
      .join('&');
  await emit('file', {
    name: 'Sarasota ' + url.split('/').at(-4) + ' ' + id,
    original_url,
  });
  async function property({
    legal,
    year,
    units,
    zoning,
    subdivision,
    kind,
    residential,
    form,
    location,
  }) {
    await emit('property', {
      parcel_identifier: id,
      property_legal_description_text: legal || null,
      property_type: kind,
      property_structure_built_year: year > 0 ? year : undefined,
      build_status: year > 0 ? 'Improved' : undefined,
      number_of_units: units > 0 ? units : undefined,
      property_usage_type: residential ? 'Residential' : undefined,
      structure_form: form,
      zoning: zoning || undefined,
      subdivision: subdivision || undefined,
    });
    await emit('normalized_address', site);
    await emit('location', location);
    for (const [rel, key] of [
      ['address', 'normalized_address'],
      ['location', 'location'],
      ['file', 'file'],
    ])
      await link('property_has_' + rel, 'property', key);
  }
  async function sale(date, amount, index) {
    check(
      Number.isSafeInteger(date) &&
        date >= Date.UTC(1800, 0, 1) &&
        date <= Date.now(),
      'Invalid transfer date',
    );
    check(
      amount === null || (Number.isFinite(amount) && amount >= 0),
      'Invalid recorded consideration',
    );
    const key = await emit(
      'sales_history',
      {
        ownership_transfer_date: new Date(date).toISOString().slice(0, 10),
        purchase_price_amount: amount ?? undefined,
      },
      'sales_history_' + index,
    );
    if (index === 0) await link('property_has_sales_history', 'property', key);
    return key;
  }
  const legal = [r.LEGAL1, r.LEGAL2, r.LEGAL3, r.LEGAL4]
    .map(clean)
    .filter(Boolean)
    .join(' ');
  const municipality = /^(?:CITY|TOWN) OF (.+)$/.exec(clean(r.MUNICIPALITY));
  if (municipality) site.municipality_name = municipality[1];
  await property({
    legal,
    year: r.YRBL,
    units: r.LIVUNITS,
    zoning: r.ZONING,
    residential: /^0[1-9]/.test(r.STCD),
    kind: /^04/.test(r.STCD) ? 'Unit' : r.YRBL > 0 ? 'Building' : 'LandParcel',
    form: r.STCD === '0100' ? 'SingleFamilyDetached' : undefined,
    location: {
      township: clean(r.TWSP) || null,
      range: clean(r.RANG) || null,
      section: clean(r.SECT) || null,
      block: clean(r.BLOCK) || null,
      lot: clean(r.LOT) || null,
    },
  });
  await emit('parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');
  if (r.LSQFT > 0) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    };
    lot.lot_area_sqft = r.LSQFT;
    lot.lot_type =
      r.LSQFT > 10890
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre';
    if (r.MeasuredAcreage > 0) lot.lot_size_acre = r.MeasuredAcreage;
    await emit('lot', lot);
    await link('property_has_lot', 'property', 'lot');
  }
  if (r.SALE_DATE != null) {
    const key = await sale(r.SALE_DATE, r.SALE_AMT, 0);
    const instrument = clean(r.LEGALREFER);
    const book = clean(r.OR_BOOK),
      page = clean(r.OR_PAGE);
    if (/^\d+$/.test(instrument) || (book && page)) {
      await emit('deed', {
        instrument_number: /^\d+$/.test(instrument) ? instrument : undefined,
        book: book || undefined,
        page: page || undefined,
      });
      await link('sales_history_has_deed', key, 'deed');
      await link('deed_has_file', 'deed', 'file');
    }
  } else
    check(!r.SALE_AMT && !r.LEGALREFER, 'Missing date for recorded transfer');
  // Name lines are not sale parties. Ignore mailing and ambiguous care-of lines.
  const owners = [
    ...new Set([r.NAME1, r.NAME_ADD2, r.NAME_ADD3].map(clean).filter(Boolean)),
  ];
  for (const [i, owner] of owners.entries()) {
    if (
      bad.test(owner) ||
      /\b(?:ET|AND|ESTATE|TR|TRUST|JR|SR|LIFE|BOX|C\/O|ADDRESS|EXEMPT)\b/.test(
        owner,
      )
    )
      continue;
    if (/\b(?:LLC|INC|CORP|LP|LTD|CORPORATION)$/.test(owner)) {
      const company = await emit(
        'company',
        { name: owner, sunbiz_document_number: null },
        'company_' + i,
      );
      await link('company_has_property', company, 'property');
    } else if (
      /^[A-Z'-]+ [A-Z'-]+(?: [A-Z'-]+)?$/.test(owner) &&
      !/[0-9]|\b(?:HOLDINGS|REALTY|ASSOCIATES|BANK|PROPERTIES|INVESTMENTS|TTEE|COMPANY|LIVING|PARTNERSHIP|ASSOCIATION|SOCIETY|CHARITIES|CHURCH|COUNTY|GOVERNMENT|DEPARTMENT|SECRETARY|SCHOOL|CITY|FOUNDATION|FUND|HOMES|AUTHORITY|REAL ESTATE|ASSOC|LLP|LTD|DEVELOPMENT|INVESTMENT|FAMILY|ADDRESS|ATTN|TRUSTEE|PROTECTED)\b/.test(
        owner,
      )
    ) {
      const person = {
        birth_date: null,
        first_name: null,
        last_name: null,
        middle_name: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
      const [last, first, middle] = owner.split(' ');
      const title = (x) =>
        x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
      Object.assign(person, {
        last_name: title(last),
        first_name: title(first),
        middle_name: middle ? title(middle) : null,
      });
      const name = await emit('person', person, 'person_' + i);
      await link('person_has_property', name, 'property');
    }
  }
  const detachedOrAttached = /^010[012]$/.test(r.STCD);
  if (r.LIVUNITS === 1 && r.LIVING > 0 && r.YRBL > 0) {
    if (detachedOrAttached) {
      const structure = {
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
      structure.attachment_type = {
        '0100': 'Detached',
        '0101': 'SemiDetached',
        '0102': 'Attached',
      }[r.STCD];
      await emit('structure', structure);
      await link('property_has_structure', 'property', 'structure');
    }
    let serial = 0;
    async function layout(type, count, extra = {}) {
      check(
        Number.isInteger(count) && count >= 0 && count <= 100,
        'Invalid layout count',
      );
      for (let i = 1; i <= count; i++) {
        const space = {
          space_type: null,
          space_type_index: null,
          flooring_material_type: null,
          size_square_feet: null,
          has_windows: null,
          window_design_type: null,
          window_material_type: null,
          window_treatment_type: null,
          is_finished: null,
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
          is_exterior: null,
          pool_condition: null,
          pool_surface_type: null,
          pool_water_quality: null,
        };
        Object.assign(
          space,
          {
            space_type: type,
            space_type_index: String(i),
            is_finished: type !== 'Pool Area',
            is_exterior: type === 'Pool Area',
          },
          extra,
        );
        const key = await emit('layout', space, 'layout_' + serial++);
        await link('property_has_layout', 'property', key);
      }
    }
    await layout(detachedOrAttached ? 'Building' : 'Living Area', 1, {
      built_year: r.YRBL,
      livable_area_sq_ft: r.LIVING,
    });
    await layout('Bedroom', r.BEDR ?? 0);
    await layout('Full Bathroom', r.BATH ?? 0);
    if (detachedOrAttached && r.POOL === 'X') await layout('Pool Area', 1);
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
