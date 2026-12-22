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
    throw Error('Expected one matching Effingham parcel');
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
    throw Error('Missing or conflicting Effingham street or unit');
  const legalUnit = /\bUNIT\s+#?([A-Z0-9-]+)\b/.exec(upper(row.LEGAL_DESC));
  if (legalUnit && legalUnit[1] !== unit) throw Error('Conflicting legal unit');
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
      throw Error('Invalid GIS transfer timestamp');
    date = new Date(ms).toISOString().slice(0, 10);
    if (['1899-12-30', '1900-01-01'].includes(date))
      throw Error('Placeholder transfer');
  }

  return { row, site, date };
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only an Effingham parcel_id string');
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200)
    throw Error('Effingham GIS HTTP ' + response.status);
  read(response.json(), id);
  await tools.capture.save('parcel', response);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
