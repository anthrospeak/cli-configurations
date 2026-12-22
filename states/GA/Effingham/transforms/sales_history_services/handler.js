// Effingham County GIS, Parcels2024. The owner mailing block is not a situs.
const url =
  'https://services.arcgis.com/9scQWTgPOi3GxJRr/arcgis/rest/services/Parcels2024/FeatureServer/0/query';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!0+$)(?:[A-Z]\d{3}|\d{4})[0-9A-Z]{4,8}$/.test(id);
const query = (id) => ({
  where: ["PARCEL_NO='" + id + "'"],
  // Omit internal document paths, editor accounts and the owner key at the source.
  outFields: [[
    'FID,ACRES,NEW_MAP,NEW_PAR,MAP400,BLOCK400,PAR400,SUB400,PIN400',
    'NEWMAP_PAR,L_MAP,L_PARCEL,MAP,BLOCK,PAR,SUB,PIN,LABEL',
    'EDIT_CODE,CODETYPE,ZCODE,Z_TYPE,ZCOUNT,Z_REQ,Z_REV,REV_DATE,USER_FLAG',
    'EDIT_DATE,Z_DATE,Zoning_Con,C_DATE,H_DATE,V_DATE,P_DATE,REB_DATE,RUB_DATE',
    'OverlayDis,OverlayCod,O_DATE,OCOUNT,WPIN,PropRecCar,GlobalID,created_da,last_edi_1',
    'NDA,PARCEL_NO,REALKEY,TOTALACRES,StreetAdd,HOUSE_NO,extension,stdirect,sttype',
    'STREET_NAM,unit,landlot,landdist,landgmd,zoningcode,LEGAL_DESC,TAXDISTRIC,HOMEEXEMPT',
    'ACC,DESIRE,LASTNAME,address1,address2,address3,CityStateZ,city,state',
    'zip,SalesDate,DEEDPAGE,PLOTPAGE,REASON,NEIGHBHOOD,SUBd_name,SUBD_lot,subd_blk',
    'subd_sec,subd_phse,PCY,CCY,FLCY,DIGCLASS,DIGSTRAT,esttax,repropkey',
    'Shape__Area,Shape__Length'
  ].join(',')],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (x) => clean(x).toUpperCase();
function read(data, id) {
  const row = data.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    row?.PARCEL_NO !== id ||
    row.WPIN !== id ||
    (clean(row.PropRecCar) && !row.PropRecCar.endsWith('&KeyValue=' + id))
  )
    throw invalidSourceRecord;
  const number = String(row.HOUSE_NO),
    name = upper(row.STREET_NAM),
    direction = upper(row.stdirect),
    type = upper(row.sttype),
    unit = upper(row.unit);
  const suffix =
    'Aly Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'
      .split(' ')
      .find((t) => upper(t) === type);
  const route = /^(?:GA |US |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
    name,
  );
  // StreetAdd omits stdirect even when the dedicated direction is populated.
  const line = upper(row.StreetAdd);
  const expected = (d) =>
    [number, d, name, type, unit].filter(Boolean).join(' ');
  if (
    !Number.isSafeInteger(row.HOUSE_NO) ||
    !/^[1-9]\d{0,5}$/.test(number) ||
    /^9{5}/.test(number) ||
    clean(row.extension) ||
    ![expected(''), expected(direction)].includes(line) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|UNAVAILABLE|NONE|NO NAME|TBD|TBA|NOT ASSIGNED|ADDRESS|N A|NA|NULL|TEST|VARIOUS|PENDING|MISSING|VACANT|X+|MULTIPLE|LOT|TRACT|PO BOX|P O BOX|APT|UNIT|BLDG|STE|SUITE)\b/.test(
      line.replaceAll('.', ''),
    ) ||
    /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (direction && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(direction)) ||
    (!suffix && (type || !route)) ||
    (unit && (!/^[A-Z0-9]+$/.test(unit) || /^0+$/.test(unit))) ||
    ['StreetAdd', 'STREET_NAM', 'unit', 'stdirect', 'sttype', 'extension'].some(
      (k) => typeof row[k] !== 'string',
    )
  )
    throw invalidSourceRecord;
  const legalUnit = /\bUNIT\s+#?([A-Z0-9-]+)\b/.exec(upper(row.LEGAL_DESC));
  if (legalUnit && legalUnit[1] !== unit) throw invalidSourceRecord;
  const site = {
    street_number: number,
    street_name: name,
    street_pre_directional_text: direction || null,
    street_post_directional_text: null,
    street_suffix_type: suffix || null,
    unit_identifier: unit || null,
    route_number: route?.[1] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'GA',
    county_name: 'Effingham',
    country_code: 'US',
  };
  const ms = row.SalesDate;
  let date = null;
  if (ms != null) {
    if (
      !Number.isSafeInteger(ms) ||
      ms % 86400000 !== 0 ||
      ms > Date.now() ||
      ms < Date.UTC(1800, 0, 1) ||
      ms === 0
    )
      throw invalidSourceRecord;
    date = new Date(ms).toISOString().slice(0, 10);
    if (['1899-12-30', '1900-01-01'].includes(date))
      throw invalidSourceRecord;
  }
  if (!date) throw invalidSourceRecord;
  return { row, site, date };
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures,
    c = caps[0],
    request = c?.request,
    q = request?.multiValueQueryString;
  const id = /^PARCEL_NO='([A-Z0-9]+)'$/.exec(q?.where?.[0])?.[1];
  const expected = query(id),
    doc = input.capture_documents?.parcel;
  if (
    !valid(id) ||
    !doc ||
    caps.length !== 1 ||
    c.name !== 'parcel' ||
    request.method !== 'GET' ||
    request.url !== url ||
    request.body != null ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) =>
        !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'));
  const { row, site, date } = read(data, id);
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  const source = 'source_http_request';
  await writeJson(source, request);
  await link('source_http_request_has_source_document', source, doc);
  async function entity(name, value, relation, from = 'property') {
    await writeJson(name, value);
    await link(name + '_has_source_http_request', name, source);
    if (relation) await link(relation, from, name);
  }
  const legal = clean(row.LEGAL_DESC);
  const zoning = clean(row.zoningcode),
    zone = clean(row.ZCODE);
  if (zoning && zone && zoning !== zone) throw Error('Conflicting zoning');
  const usage = {
    R: 'Residential',
    C: 'Commercial',
    A: 'Agricultural',
    I: 'Industrial',
  }[clean(row.DIGCLASS)];
  await entity('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
    property_usage_type: usage,
    subdivision: clean(row.SUBd_name) || undefined,
    zoning: zoning || zone || undefined,
  });
  await entity('normalized_address', site, 'property_has_address');
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replaceAll("'", '%27')
            .replaceAll('*', '%2A'),
      )
      .join('&');
  await entity(
    'file',
    {
      name: 'Effingham County GIS Parcels2024',
      original_url,
      file_format: null,
    },
    'property_has_file',
  );
  function part(field, pattern) {
    const value = upper(row[field]),
      printed = pattern.exec(upper(legal))?.[1];
    if (value && printed && value !== printed)
      throw Error('Conflicting ' + field);
    return value || printed || null;
  }
  const lot = part('SUBD_lot', /\b(?:LOT|LT) ([A-Z0-9-]+)(?: BLK | BLOCK |$)/);
  const block = part('subd_blk', /\b(?:BLK|BLOCK) ([A-Z0-9-]+)$/);
  await entity(
    'location',
    { lot, block, township: null, range: null, section: null },
    'property_has_location',
  );
  if (date)
    await entity(
      'sales_history',
      { ownership_transfer_date: date },
      'property_has_sales_history',
    );
  await link('sales_history_has_file', 'sales_history', 'file');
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
