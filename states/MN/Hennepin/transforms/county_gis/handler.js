const url =
  'https://gis.hennepin.us/arcgis/rest/services/HennepinData/LAND_PROPERTY/MapServer/1/query';
function where(id) {
  if (typeof id !== 'string' || !/^(?!0{13})\d{13}$/.test(id))
    throw invalidSourceRecord;
  return "PID='" + id + "'";
}
function parcel(data, clause) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw invalidSourceRecord;
  const feature = data.features[0];
  if (where(feature.attributes.PID) !== clause || feature.attributes.PROPERTY_STATUS_CD !== '0')
    throw invalidSourceRecord;
  return feature;
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function site(line) {
  const raw = clean(line).toUpperCase();
  const placeholder =
    /\b(?:TBD|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO LOCATION|NOT AVAILABLE|UNADDRESSED|UNDETERMINED|TBA|MULTIPLE|VARIOUS|N A|NA|PENDING|BOX|LOT|TRACT)\b/;
  if (placeholder.test(raw)) throw Error('Placeholder site');
  const m =
    /^([1-9]\d{0,6}) ([A-Z0-9 .'-]+?)(?: (?:# *|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(raw);
  if (!m || (m[3] && /^(?:0+|-+)$/.test(m[3]))) throw Error('Invalid street or unit');
  const words = m[2].replace(/\./g, '').split(' ');
  const dir = /^(N|E|S|W|NE|NW|SE|SW)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const suffixes =
    'Ave Blvd Ct Cir Dr Ln Pl Pkwy Rd St Ter Trl Way Rdg Path Hwy Cv Loop Pt Grv Sq Pass Run Xing Walk Gln'.split(
      ' ',
    );
  const token = words.pop();
  const suffix =
    suffixes.find((s) => s.toUpperCase() === token) ||
    {
      LA: 'Ln',
      AV: 'Ave',
      TERR: 'Ter',
      TR: 'Trl',
      AVENUE: 'Ave',
      STREET: 'St',
      DRIVE: 'Dr',
      ROAD: 'Rd',
    }[token];
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  const name = words.join(' ');
  if (
    !suffix ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|SUITE|STE|APT|AND|N|E|S|W|NE|NW|SE|SW|\d+)\b/.test(name) ||
    !/^\w[\w' -]*$/.test(name)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'MN',
    county_name: 'Hennepin',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: m[3] || null,
    route_number: null,
  };
}
async function writer({ input, writeJson, writeRelationship }) {
  let serial = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  const captures = input.captures.captures;
  const sources = new Map();
  for (const { name, request } of captures) {
    if (sources.has(name) || request.method !== 'GET' || !input.capture_documents[name])
      throw Error('Unexpected or missing capture');
    const id = 'source_http_request_' + name;
    sources.set(name, id);
    await writeJson(id, request);
    await link('source_http_request_has_source_document', id, input.capture_documents[name]);
  }
  async function add(type, value, names, key = type) {
    await writeJson(key, value);
    for (const name of names) await link(type + '_has_source_http_request', key, sources.get(name));
    return key;
  }
  return { add, link, captures };
}
function property(pid, classification, subdivision, lot, block, bounds, year) {
  const legal = [lot && 'Lot ' + lot, block && 'Block ' + block, subdivision, bounds]
    .filter(Boolean)
    .join(', ');
  const p = {
    parcel_identifier: pid,
    property_legal_description_text: legal || null,
    property_type:
      {
        TOWNHOUSE: 'Townhouse',
        CONDOMINIUM: 'Condominium',
        DUPLEX: 'Duplex',
        'SINGLE FAMILY': 'SingleFamily',
      }[classification] || 'LandParcel',
  };
  if (
    ['RESIDENTIAL', 'TOWNHOUSE', 'CONDOMINIUM', 'DUPLEX', 'SINGLE FAMILY'].includes(classification)
  )
    p.property_usage_type = 'Residential';
  if (classification === 'COMMERCIAL') p.property_usage_type = 'Commercial';
  if (classification === 'INDUSTRIAL') p.property_usage_type = 'Industrial';
  if (subdivision) p.subdivision = subdivision;
  if (/^(?:1[789]|20)\d\d$/.test(year)) {
    p.property_structure_built_year = Number(year);
    p.build_status = 'Improved';
  }
  return p;
}
async function mapPreparedRecord(ctx) {
  const { captures, add, link } = await writer(ctx);
  const req = captures[0]?.request,
    q = req?.multiValueQueryString;
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req.url !== url ||
    q.where.length !== 1 ||
    q.outFields.join() !== '*' ||
    q.returnGeometry.join() !== 'true' ||
    q.outSR.join() !== '4326'
  )
    throw invalidSourceRecord;
  const { attributes: r, geometry } = parcel(
    JSON.parse(await ctx.readCapture('parcel')),
    q.where[0],
  );
  const sources = ['parcel'];
  const unit = clean(r.CONDO_NO);
  if (
    clean(r.MULTI_ADDR_IND) ||
    clean(r.FRAC_HOUSE_NO) ||
    !Number.isSafeInteger(r.HOUSE_NO) ||
    r.HOUSE_NO < 1 ||
    clean(r.MORE_METES_BNDS_IND)
  )
    throw Error('Multiple, fractional or incomplete parcel');
  const address = site(r.HOUSE_NO + ' ' + clean(r.STREET_NM) + (unit ? ' #' + unit : ''));
  // The site's postal municipality and ZIP precede the separate taxpayer address fields.
  address.city_name = clean(r.MAILING_MUNIC_NM) || null;
  address.municipality_name = clean(r.MUNIC_NM) || null;
  address.postal_code = clean(r.ZIP_CD) || null;
  for (const town of [address.city_name, address.municipality_name])
    if (
      town &&
      (!/^[A-Z][A-Z '-]+$/.test(town) ||
        /^(?:UNKNOWN|NONE|TBD|NA|NULL|UNAVAILABLE|UNASSIGNED)$/.test(town))
    )
      throw Error('Invalid municipality');
  if (
    (address.postal_code && !/^5[56]\d{3}$/.test(address.postal_code)) ||
    address.unit_identifier !== (unit || null)
  )
    throw invalidSourceRecord;
  const lot = clean(r.LOT) || null,
    block = clean(r.BLOCK) || null;
  const bounds = [1, 2, 3, 4]
    .map((i) => clean(r['METES_BNDS' + i]))
    .filter(Boolean)
    .join(' ');
  const legalUnit = /^UNIT (?:NO\.? )?([A-Z0-9-]+)\b/.exec(bounds);
  if (legalUnit && legalUnit[1] !== unit) throw invalidSourceRecord;
  const classes = [1, 2, 3, 4].map((i) => clean(r['PR_TYP_NM' + i])).filter(Boolean);
  const p = property(
    r.PID,
    classes.length === 1 ? classes[0] : '',
    clean(r.ABBREV_ADDN_NM),
    lot,
    block,
    bounds,
    clean(r.BUILD_YR),
  );
  await add('property', p, sources);
  await add('normalized_address', address, sources);
  await link('property_has_address', 'property', 'normalized_address');
  await add('parcel', { parcel_identifier: r.PID }, sources);
  await link('property_has_parcel', 'property', 'parcel');
  const loc = { lot, block, section: null, township: null, range: null };
  const geo = {};
  if (r.LAT != null || r.LON != null) {
    if (!(r.LAT > 44 && r.LAT < 46 && r.LON < -92 && r.LON > -95))
      throw Error('Invalid county coordinates');
    geo.latitude = loc.latitude = r.LAT;
    geo.longitude = loc.longitude = r.LON;
  }
  await add('location', loc, sources);
  await link('property_has_location', 'property', 'location');
  if (geometry?.rings?.length === 1) {
    const ring = geometry.rings[0];
    if (
      ring.length < 4 ||
      ring[0].join() !== ring.at(-1).join() ||
      ring.some(([x, y]) => !(x < -92 && x > -95 && y > 44 && y < 46))
    )
      throw invalidSourceRecord;
    geo.polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
  }
  if (Object.keys(geo).length) {
    await add('geometry', geo, sources);
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  if (Number.isFinite(r.PARCEL_AREA) && r.PARCEL_AREA >= 1) {
    await add(
      'lot',
      {
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        lot_area_sqft: Math.round(r.PARCEL_AREA),
        lot_size_acre: r.PARCEL_AREA / 43560,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      sources,
    );
    await link('property_has_lot', 'property', 'lot');
  }
  // Only OWNER_NM establishes ownership. TAXPAYER_NM may identify a different party.
  const title = (s) => s[0] + s.slice(1).toLowerCase();
  const owner = clean(r.OWNER_NM);
  if (/\b(?:LLC|INC|CORP|LTD|LLP|LP)\.?$/.test(owner) && !owner.includes(' & ')) {
    await add('company', { name: owner, sunbiz_document_number: null }, sources);
    await link('company_has_property', 'company', 'property');
  } else if (
    !/\b(?:TRUST|ESTATE|BANK|TRUSTEE|ET AL|LLC|INC|CORP|FUND|LTD|LLP|LP|ASSOCIATION|CHURCH|CITY|COUNTY|SCHOOL|HOMES|PROPERTIES|INVESTMENTS|COMPANY|PARTNERS|FOUNDATION|REALTY|HOLDINGS|JR|SR|II|III|IV)\b/.test(
      owner,
    )
  ) {
    let n = 0;
    for (const entry of new Set(owner.split(' & '))) {
      const m = /^([A-Z]+) (?:([A-Z]+) )?([A-Z]{2,})$/.exec(entry);
      if (!m) continue;
      const key = await add(
        'person',
        {
          first_name: title(m[1]),
          middle_name: m[2] ? title(m[2]) : null,
          last_name: title(m[3]),
          prefix_name: null,
          suffix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        sources,
        'person_' + ++n,
      );
      await link('person_has_property', key, 'property');
    }
  }
  // SALE_DATE is YYYYMM, with no transfer day. Tax figures have no year in this layer.
  if (
    !/\b(?:MULTI(?:PLE)?[- ]?(?:PARCEL|PID|PROPERTY)|BULK SALE|PARCELS|PIDS)\b/i.test(
      r.SALE_CODE_NAME,
    ) &&
    r.SALE_PRICE > 0 &&
    /^\d{4}(?:0[1-9]|1[0-2])$/.test(r.SALE_DATE)
  ) {
    const sale = { purchase_price_amount: r.SALE_PRICE, ownership_transfer_date: null };
    const type = clean(r.SALE_CODE_NAME);
    if (type === 'PROBATE DEED') sale.sale_type = 'ProbateSale';
    await add('sales_history', sale, sources);
    await link('property_has_sales_history', 'property', 'sales_history');
    const deeds = {
      'WARRANTY DEED': 'Warranty Deed',
      'QUIT CLAIM DEED': 'Quitclaim Deed',
      'CONTRACT FOR DEED': 'Contract for Deed',
      'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
    };
    if (deeds[type]) {
      await add('deed', { deed_type: deeds[type] }, sources);
      await link('sales_history_has_deed', 'sales_history', 'deed');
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
