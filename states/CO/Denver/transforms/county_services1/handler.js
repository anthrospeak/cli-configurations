const service = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
function situs(p) {
  const zip = p.SITUS_ZIP?.match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !/^[1-9]\d*$/.test(p.SITUS_ADDR_NBR) ||
    !p.SITUS_STR_NAME?.trim() ||
    !/[A-Z]/i.test(p.SITUS_STR_NAME) ||
    /^(?:UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NONE|N\/?A|NULL|TBD|NOT ASSIGNED|VACANT|UNAVAILABLE)$/i.test(
      p.SITUS_STR_NAME.trim(),
    ) ||
    (p.SITUS_UNIT_IDENT != null &&
      (!p.SITUS_UNIT_IDENT.trim() ||
        /^(?:UNKNOWN|NONE|N\/?A|TBD|NULL)$/i.test(p.SITUS_UNIT_IDENT.trim()))) ||
    zip?.[1] === '00000' ||
    !zip ||
    p.SITUS_STATE !== 'CO' ||
    p.SITUS_CITY !== 'DENVER' ||
    p.SITUS_ADDRESS_LINE2 ||
    (p.SITUS_UNIT_TYPE && !p.SITUS_UNIT_IDENT)
  )
    throw invalidSourceRecord;
  const street = [
    p.SITUS_ADDR_NBR,
    p.SITUS_ADDR_NBR_SUFFIX,
    p.SITUS_STR_NAME_PRE_MOD,
    p.SITUS_STR_NAME_PRE_DIR,
    p.SITUS_STR_NAME_PRE_TYPE,
    p.SITUS_STR_NAME,
    p.SITUS_STR_NAME_POST_TYPE,
    p.SITUS_STR_NAME_POST_DIR,
    p.SITUS_STR_NAME_POST_MOD,
    p.SITUS_UNIT_TYPE,
    p.SITUS_UNIT_IDENT,
  ]
    .filter(Boolean)
    .join(' ');
  if (street !== p.SITUS_ADDRESS_LINE1?.trim().replace(/\s+/g, ' '))
    throw invalidSourceRecord;
  const suffix = p.SITUS_STR_NAME_POST_TYPE;
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Denver',
    city_name: p.SITUS_CITY,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    street_number: [p.SITUS_ADDR_NBR, p.SITUS_ADDR_NBR_SUFFIX].filter(Boolean).join(' '),
    street_name: [
      p.SITUS_STR_NAME_PRE_MOD,
      p.SITUS_STR_NAME_PRE_TYPE,
      p.SITUS_STR_NAME,
      p.SITUS_STR_NAME_POST_MOD,
    ]
      .filter(Boolean)
      .join(' '),
    street_pre_directional_text: p.SITUS_STR_NAME_PRE_DIR || null,
    street_post_directional_text: p.SITUS_STR_NAME_POST_DIR || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: p.SITUS_UNIT_IDENT || null,
    route_number: null,
  };
}

// Denver indexes plats with the subdivision either before or after the lot and block.
function plat(text) {
  const value = text?.trim().toUpperCase().replace(/\s+/g, ' ') || '';
  const first = value.match(/^L\s*(\d+(?: & \d+)*) BLK\s*(\d+) (.+)$/);
  const last = value.match(/^(.+) (?:B|BLK)\s*(\d+) L\s*(\d+(?: & \d+)*)$/);
  if (!first && !last) return null;
  return first
    ? { lot: first[1], block: first[2], subdivision: first[3] }
    : { lot: last[3], block: last[2], subdivision: last[1] };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  function request(key) {
    const matches = captures.filter((c) => c.name === key);
    if (matches.length !== 1) throw Error('Missing or duplicate capture ' + key);
    return matches[0].request;
  }
  const parcelPath = 'ODC_PROP_PARCELS_A/FeatureServer/245';
  const parcelRequest = request('parcel');
  const query = parcelRequest.multiValueQueryString;
  if (
    parcelRequest.method !== 'GET' ||
    parcelRequest.url !== service + parcelPath + '/query' ||
    query?.where?.length !== 1 ||
    query.outFields?.[0] !== '*'
  )
    throw Error('Unexpected parcel query');
  const layer = JSON.parse(await readCapture('parcel'));
  if (layer.error || layer.exceededTransferLimit || !Array.isArray(layer.features))
    throw invalidSourceRecord;
  const feature = layer.features[0];
  const p = feature?.attributes;
  const id = p?.SCHEDNUM;
  if (
    layer.features.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{13}$/.test(id) ||
    /^0+$/.test(id) ||
    query.where[0] !== "SCHEDNUM='" + id + "'" ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id)
  )
    throw invalidSourceRecord;
  if ([p.MAPNUM, p.BLKNUM, p.PARCELNUM, p.APPENDAGE].join('') !== id)
    throw invalidSourceRecord;
  const address = situs(p);
  const legal = plat(p.LEGAL_DESC);
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to + '_' + type });
  }
  for (const { name, request } of captures)
    await writeJson('source_http_request_' + name.replace(/-/g, '_'), request);
  async function emit(type, name, entity, ...keys) {
    await writeJson(name, entity);
    for (const key of keys)
      await link(
        type + '_has_source_http_request',
        name,
        'source_http_request_' + key.replace(/-/g, '_'),
      );
  }
  await emit('normalized_address', 'normalized_address', address, 'parcel');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: p.LEGAL_DESC?.trim() || null,
  };
  if (legal) property.subdivision = legal.subdivision;
  if (p.ZONE_10) property.zoning = p.ZONE_10;
  if (p.TOT_UNITS > 0) property.number_of_units = p.TOT_UNITS;
  if (/^SFR\b/i.test(p.D_CLASS_CN)) {
    property.property_usage_type = 'Residential';
  }
  if (p.RES_ORIG_YEAR_BUILT >= 1000) {
    property.property_structure_built_year = p.RES_ORIG_YEAR_BUILT;
    property.build_status = 'Improved';
  }
  await emit('property', 'property', property, 'parcel');
  const location = {
    township: null,
    range: null,
    section: null,
    lot: legal?.lot || null,
    block: legal?.block || null,
  };
  const rings = feature.geometry?.rings;
  // Derive a map location from the WGS84 parcel extent. The situs X/Y are State Plane feet.
  if (rings?.length && layer.spatialReference?.wkid === 4326) {
    const points = rings.flat();
    const midpoint = (axis) => {
      const values = points.map((point) => point[axis]);
      return (Math.min(...values) + Math.max(...values)) / 2;
    };
    location.longitude = midpoint(0);
    location.latitude = midpoint(1);
  }
  await emit('location', 'location', location, 'parcel');
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcel');
  await link('property_has_parcel', 'property', 'parcel');
  if (rings?.length === 1 && layer.spatialReference?.wkid === 4326) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }));
    if (polygon.length < 4 || JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)))
      throw Error('Open parcel boundary');
    await emit('geometry', 'geometry', { polygon }, 'parcel');
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  if (Number.isInteger(p.LAND_AREA) && p.LAND_AREA > 0) {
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
    lot.lot_area_sqft = p.LAND_AREA;
    lot.lot_size_acre = p.LAND_AREA / 43560;
    lot.lot_type =
      p.LAND_AREA > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre';
    await emit('lot', 'lot', lot, 'parcel');
    await link('property_has_lot', 'property', 'lot');
  }
  async function party(value) {
    const name = value?.trim().toUpperCase();
    if (!name) return;
    let data, type;
    if (
      /\b(?:LLC|LTD|CORP|CORPORATION|INC|BANK|COMPANY|ASSOCIATION|LP|GROUP|PARTNERSHIP)\b/.test(
        name,
      )
    ) {
      type = 'company';
      data = { name, sunbiz_document_number: null };
    } else {
      // A single comma is Denver's explicit last,first separator.
      const person = name.match(
        /^([A-Z]+(?:[ '-][A-Z]+)*),\s*([A-Z]+)(?: ([A-Z ]+?))?(?: (JR|SR|II|III|IV))?$/,
      );
      if (!person || /\b(?:TRUST|ESTATE|TRUSTEE|ET AL|AND)\b/.test(name)) return;
      const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) || null;
      const suffix = person[4] || null;
      data = {
        last_name: title(person[1]),
        first_name: title(person[2]),
        middle_name: title(person[3]),
        suffix_name: suffix === 'JR' ? 'Jr.' : suffix === 'SR' ? 'Sr.' : suffix,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
      type = 'person';
    }
    await emit(type, type, data, 'parcel');
    return type;
  }
  const owner = await party(p.OWNER_NAME);
  if (owner) {
    await link(owner + '_has_property', owner, 'property');
    // Keep a separate mailing address when the published line omits the situs prefix.
    const line = p.OWNER_ADDRESS_LINE1?.trim();
    const noPrefix = [address.street_number, address.street_name, p.SITUS_STR_NAME_POST_TYPE]
      .filter(Boolean)
      .join(' ');
    if (
      p.OWNER_CITY === address.city_name &&
      p.OWNER_STATE === address.state_code &&
      p.OWNER_ZIP === p.SITUS_ZIP &&
      !p.OWNER_ADDRESS_LINE2 &&
      (line === p.SITUS_ADDRESS_LINE1 ||
        (!address.unit_identifier && !address.street_post_directional_text && line === noPrefix))
    ) {
      let dest = 'normalized_address';
      if (line !== p.SITUS_ADDRESS_LINE1) {
        dest = 'normalized_address_mailing';

        await emit(
          'normalized_address',
          dest,
          { ...address, street_pre_directional_text: null },
          'parcel',
        );
      }
      await link(owner + '_has_mailing_address', owner, dest);
    } else if (line && !p.OWNER_ADDRESS_LINE2 && p.OWNER_CITY && /^[A-Z]{2}$/.test(p.OWNER_STATE)) {
      const m = line.match(
        /^(\d+[A-Z]?) (?:([NSEW]) )?([A-Z0-9 '-]+?) (ST|AVE|DR|CT|PL|BLVD|WAY|RD|LN|PKWY|CIR)$/,
      );
      const zip = p.OWNER_ZIP?.match(/^(\d{5})(?:-(\d{4}))?$/);
      if (
        m &&
        zip &&
        zip[1] !== '00000' &&
        !/^(?:UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL)$/i.test(m[3]) &&
        !/\b(?:N|E|W|S|NE|NW|SW|SE)\b/.test(m[3])
      ) {
        const dest = 'normalized_address_mailing';

        await emit(
          'normalized_address',
          dest,
          {
            country_code: 'US',
            state_code: p.OWNER_STATE,
            city_name: p.OWNER_CITY,
            postal_code: zip[1],
            plus_four_postal_code: zip[2] || null,
            street_number: m[1],
            street_name: m[3],
            street_pre_directional_text: m[2] || null,
            street_post_directional_text: null,
            street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
            unit_identifier: null,
            route_number: null,
          },
          'parcel',
        );

        await link(owner + '_has_mailing_address', owner, dest);
      }
    }
  }

  if (p.SALE_DATE != null) {
    if (p.SALE_PRICE != null && (!Number.isFinite(p.SALE_PRICE) || p.SALE_PRICE < 0))
      throw Error('Invalid sale price');
    if (
      !Number.isSafeInteger(p.SALE_DATE) ||
      p.SALE_DATE <= 0 ||
      typeof p.RECEPTION_NUM !== 'string' ||
      !/^0*[1-9]\d*$/.test(p.RECEPTION_NUM)
    )
      throw Error('Invalid parcel sale');
    const date = new Date(p.SALE_DATE).toISOString().slice(0, 10);
    if (
      (p.SALE_YEAR != null && String(p.SALE_YEAR) !== date.slice(0, 4)) ||
      (p.SALE_MONTHDAY != null && p.SALE_MONTHDAY !== date.slice(5, 7) + date.slice(8))
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date };
    const evidence = ['parcel'];
    if (p.SALE_PRICE > 0) {
      const req = request('receptions');
      const data = JSON.parse(await readCapture('receptions'));
      if (
        req.method !== 'GET' ||
        req.url !== service + parcelPath + '/query' ||
        req.multiValueQueryString?.where?.length !== 1 ||
        req.multiValueQueryString.where[0] !== "RECEPTION_NUM='" + p.RECEPTION_NUM + "'" ||
        req.multiValueQueryString.returnCountOnly?.[0] !== 'true' ||
        data.error ||
        data.exceededTransferLimit ||
        !Number.isSafeInteger(data.count) ||
        data.count < 1
      )
        throw Error('Invalid reception count');
      if (data.count === 1 && Number.isFinite(p.SALE_PRICE))
        sale.purchase_price_amount = p.SALE_PRICE;
      evidence.push('receptions');
    }
    await emit('sales_history', 'sales_history', sale, ...evidence);
    await link('property_has_sales_history', 'property', 'sales_history');

    const deed = { instrument_number: p.RECEPTION_NUM };
    const kind = {
      WD: 'Warranty Deed',
      SW: 'Special Warranty Deed',
      QC: 'Quitclaim Deed',
      PR: 'Personal Representative Deed',
      PT: "Trustee's Deed",
    }[p.ASAL_INSTR?.split(':')[0]];
    if (kind) deed.deed_type = kind;
    await emit('deed', 'deed', deed, 'parcel');
    await link('sales_history_has_deed', 'sales_history', 'deed');
  } else if (p.SALE_YEAR || p.SALE_MONTHDAY || p.SALE_PRICE > 0)
    throw Error('Incomplete parcel sale');
  // Require both independently rounded assessment bases and the 2026
  // publication vintage. A layer edit date alone does not identify a roll.
  const value = p.APPRAISED_TOTAL_VALUE;
  if (/^SFR\b/i.test(p.D_CLASS_CN) && value > 0) {
    const req = request('publication');
    const meta = JSON.parse(await readCapture('publication'));
    const year = new Date(meta.editingInfo?.dataLastEditDate).getUTCFullYear();
    if (
      year !== 2026 ||
      req.method !== 'GET' ||
      req.url !== service + parcelPath ||
      meta.id !== 245 ||
      meta.error ||
      value !== p.APPRAISED_LAND_VALUE + p.APPRAISED_IMP_VALUE ||
      Math.abs(p.ASSESSED_TOTAL_VALUE_LOCAL - (value - Math.min(value * 0.1, 70000)) * 0.068) >
        10 ||
      Math.abs(p.ASSESSED_TOTAL_VALUE_SCH - value * 0.0705) > 10
    )
      throw invalidSourceRecord;
    for (const basis of ['LOCAL', 'SCH']) {
      const assessed = p['ASSESSED_TOTAL_VALUE_' + basis];
      const amounts = [
        p['ASSESSED_LAND_VALUE_' + basis],
        p['ASSESSED_BLDG_VALUE_' + basis],
        p['EXEMPT_AMT_' + basis],
        p['TAXABLE_AMT_' + basis],
      ];
      if (
        ![...amounts, value, p.APPRAISED_LAND_VALUE, p.APPRAISED_IMP_VALUE].every(
          (x) => Number.isFinite(x) && x >= 0,
        ) ||
        assessed !== amounts[0] + amounts[1] ||
        assessed !== amounts[2] + amounts[3]
      )
        throw Error('Assessment mismatch ' + basis);
    }
    const tax = {
      tax_year: year,
      property_market_value_amount: value,
      property_land_amount: p.APPRAISED_LAND_VALUE,
      property_building_amount: p.APPRAISED_IMP_VALUE,
      property_assessed_value_amount: p.ASSESSED_TOTAL_VALUE_LOCAL,
      property_taxable_value_amount: p.TAXABLE_AMT_LOCAL,
      property_exemption_amount: p.EXEMPT_AMT_LOCAL,
      county_taxable_value_amount: p.TAXABLE_AMT_LOCAL,
      city_taxable_value_amount: p.TAXABLE_AMT_LOCAL,
      school_taxable_value_amount: p.TAXABLE_AMT_SCH,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    await emit('tax', 'tax', tax, 'parcel', 'publication');
    await link('property_has_tax', 'property', 'tax');
  }
  await emit(
    'file',
    'file',
    {
      name: 'Denver property record ' + id,
      original_url:
        request('parcel').url +
        '?where=SCHEDNUM%3D%27' +
        id +
        '%27&outFields=%2A&returnGeometry=true&outSR=4326&f=json',
    },
    'parcel',
  );
  await link('property_has_file', 'property', 'file');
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
