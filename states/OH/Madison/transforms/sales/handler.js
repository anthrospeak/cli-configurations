// Madison County Ohio Engineer parcels joined to Auditor records by the publisher.
const validPin = (id) => typeof id === 'string' && /^\d{2}-\d{5}\.\d{3}$/.test(id);
const capture = 'parcels';
const url =
  'https://services8.arcgis.com/HCOT30BFUWvevW8A/arcgis/rest/services/Parcels_Engineer/FeatureServer/13/query';
const fields =
  'TAXPIN,PPAddress,Number,PreDirecti,Street,StreetSuff,PostDirect,UnitDesign,Unit,City,State,ZipCode,Legal_Desc,ACREAGE,LOT,XFER_DATE';
const query = (id) => ({
  where: ["TAXPIN='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    data.features[0]?.attributes?.TAXPIN === id &&
    Object.keys(data.features[0].attributes).sort().join() === fields.split(',').sort().join()
  );
}
const clean = (v) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, ' ') : '');
const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
const suffixes =
  'St Rd Ave Ln Dr Ct Cir Ter Blvd Way Pl Hwy Trl Pkwy Sq Loop Run Xing Row Hts Plz Pt Aly Cv Pike Rdg Grv Mnr Park Walk Lk Trce Path Ext Byp Crk'.split(
    ' ',
  );
function suffix(value) {
  const full = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    TERRACE: 'TER',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    HIGHWAY: 'HWY',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
  };
  return suffixes.find((s) => s.toUpperCase() === (full[value] || value));
}
function situs(a) {
  for (const key of Object.keys(a)) {
    if (key !== 'ACREAGE' && key !== 'XFER_DATE' && a[key] !== null && typeof a[key] !== 'string')
      return null;
  }
  const number = clean(a.Number);
  const pre = clean(a.PreDirecti);
  const street = clean(a.Street);
  const type = clean(a.StreetSuff);
  const post = clean(a.PostDirect);
  const unit = clean(a.Unit);
  const design = clean(a.UnitDesign);
  const city = clean(a.City);
  const zip = clean(a.ZipCode);
  const code = /^(4[3-5]\d{3})(?:-?(\d{4}))?$/.exec(zip);
  const route = /^(?:SR|US|STATE ROUTE|US ROUTE|CR|TR) (\d+[A-Z]?)$/.exec(street);
  if (
    !/^0*[1-9]\d*[A-Z]?(?: 1\/2)?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|VACANT|PO BOX|P O BOX|APT|SUITE|STE|UNIT|BLDG|AND|OR)\b/.test(street) ||
    (!route && (!/[A-Z]/.test(street) || /\b\d+\b/.test(street))) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (type && !suffix(type)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit)) ||
    (design && (!unit || !/^(?:UNIT|SUITE|STE|APT|#)$/.test(design))) ||
    (city && (!/^[A-Z][A-Z '-]+$/.test(city) || /^(?:UNKNOWN|NONE|NULL|NA|TBD)$/.test(city))) ||
    (zip && !code) ||
    (clean(a.State) && clean(a.State) !== 'OH')
  ) return null;
  // Never discard a secondary address or an extra site on the combined line.
  const line = [number, pre, street, type, post, design, unit].filter(Boolean).join(' ');
  if (clean(a.PPAddress) !== line) return null;
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix(type) ?? null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: route?.[1] ?? null,
    city_name: city || null,
    county_name: 'Madison',
    state_code: 'OH',
    country_code: 'US',
    postal_code: code?.[1] ?? null,
    plus_four_postal_code: code?.[2] ?? null,
  };
}
export async function handler(ctx) {
  const list = ctx.input?.captures?.captures;
  if (!Array.isArray(list) || list.length !== 1 || list[0]?.name !== capture)
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[capture]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const request = list[0].request;
  const q = request?.multiValueQueryString;
  const id = requestPin(q);
  if (
    !validPin(id) ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url'
  )
    return ctx.reject('INVALID_REQUEST');
  const archiveId = ctx.input.captures.request_identifier;
  if (archiveId != null && archiveId !== id) return ctx.reject('CONFLICTING_REQUEST_ID');
  const expected = query(id);
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    return ctx.reject('INVALID_QUERY');
  const raw = await ctx.readCapture(capture);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return ctx.reject('INVALID_JSON');
    throw error;
  }
  if (!validResponse(data, id)) return ctx.reject('INVALID_PARCEL_RESPONSE');
  return transform(ctx, request, id, data);
}
const requestPin = (q) => /^TAXPIN='([^']+)'$/.exec(q?.where?.[0])?.[1];
async function transform(ctx, request, id, data) {
  const { attributes: a } = data.features[0];
  const site = situs(a);
  if (!site) return ctx.reject('INVALID_SITUS');
  // A single GIS transfer date gives no evidence of price, instrument or sale type.
  const ms = a.XFER_DATE;
  if (ms === null) return ctx.skip('NO_TRANSFER_DATE');
  if (!Number.isSafeInteger(ms) || ms % 86400000 !== 0 || ms === 0 ||
      ms < Date.UTC(1000, 0, 1) || ms > Date.now())
    return ctx.reject('INVALID_TRANSFER_DATE');
  const date = new Date(ms).toISOString().slice(0, 10);
  const trace = (key, entity, field) =>
    ctx.map(capture, ['features', 0, 'attributes', key], { entity, field });
  const source = 'source_http_request';
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, name: [type, from, to].join('_'), from, to });
  async function entity(type, value, index = '') {
    const name = type + index;
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  const legal = a.Legal_Desc?.trim() || null;
  const lot = a.LOT?.trim();
  const lotId = lot && !/^(?:0+|NONE|NULL|UNKNOWN|N\/A)$/i.test(lot) ? lot : null;
  trace('TAXPIN', 'property', 'parcel_identifier');
  if (legal) trace('Legal_Desc', 'property', 'property_legal_description_text');
  if (lotId) trace('LOT', 'location', 'lot');
  for (const [key, field] of Object.entries({
    Number: 'street_number',
    PreDirecti: 'street_pre_directional_text',
    Street: 'street_name',
    StreetSuff: 'street_suffix_type',
    PostDirect: 'street_post_directional_text',
    Unit: 'unit_identifier',
    City: 'city_name',
    ZipCode: 'postal_code',
    State: 'state_code',
  })) if (clean(a[key])) trace(key, 'normalized_address', field);
  if (site.route_number) trace('Street', 'normalized_address', 'route_number');
  if (site.plus_four_postal_code) trace('ZipCode', 'normalized_address', 'plus_four_postal_code');
  await ctx.writeJson(source, request);
  await link('source_http_request_has_source_document', source, ctx.input.capture_documents[capture]);
  await entity('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  });
  await link('property_has_address', 'property', await entity('normalized_address', site));
  await link(
    'property_has_location',
    'property',
    await entity('location', { section: null, range: null, township: null, block: null, lot: lotId }),
  );
  await link(
    'property_has_file',
    'property',
    await entity('file', {
      name: 'Madison County Ohio Engineer and Auditor parcel layer',
      original_url: 'https://www.arcgis.com/home/item.html?id=9264b400772c4c76969da85ef49b1c4e',
    }),
  );
  trace('XFER_DATE', 'sales_history', 'ownership_transfer_date');
  await entity('sales_history', { ownership_transfer_date: date });
  await link('property_has_sales_history', 'property', 'sales_history');
  await link('sales_history_has_file', 'sales_history', 'file');
}
