// Adams County Eye on Adams. Only this permit feature supplies property facts.
const url =
  'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/Building_Permits_Eye_On_Adams/FeatureServer/0/query';
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (value) => clean(value).toUpperCase();

function work(row) {
  const text = upper([row.TypeOfWork, row.Description].join(' '));
  const types = [
    [/\b(?:WATER HEATER|PLUMBING|SEWER)\b/, 'Plumbing'],
    [/\b(?:FURNACE|HVAC|AIR CONDITION(?:ER|ING))\b/, 'MechanicalHVAC'],
    [/\b(?:ROOFING|REROOF|SHINGLES)\b/, 'Roofing'],
    [/\b(?:ELECTRICAL|WIRE NEW SERVICE|ELECTRIC SERVICE)\b/, 'Electrical'],
    [/\b(?:DEMOLITION|DEMOLISH)\b/, 'Demolition'],
    [/\bSOLAR\b/, 'Solar'],
  ].filter(([pattern]) => pattern.test(text));
  const category = clean(row.ClassOfWork);
  const improvement_action = [
    'New',
    'Replacement',
    'Repair',
    'Alteration',
    'Addition',
    'Remove',
  ].includes(category)
    ? category
    : !category && /\b(?:REPLACE|REPLACEMENT|R&R)\b/.test(text)
      ? 'Replacement'
      : !category && /\bWIRE NEW SERVICE\b/.test(text)
        ? 'New'
        : null;
  const improvement_type =
    types.length === 1
      ? types[0][1]
      : category === 'Addition'
        ? 'BuildingAddition'
        : 'GeneralBuilding';
  return { improvement_action, improvement_type };
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const request = captures[0]?.request;
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request?.url !== url ||
    request.method !== 'GET'
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('permit'));
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const row = data.features[0].attributes;
  const id = row.RecordID_;
  if (
    !/^BDP\d{2}-\d+$/.test(id) ||
    id !== input.captures.request_identifier ||
    request.multiValueQueryString?.where?.join() !== "RecordID_='" + id + "'" ||
    row.ApplicationStatus !== 'Permit Issued' ||
    row.REC_STATUS !== 'A' ||
    !Number.isSafeInteger(row.CaseOpened) ||
    new Date(row.CaseOpened).toISOString().slice(0, 4) !== row.Year
  )
    throw invalidSourceRecord;
  const number = String(row.HouseNumber),
    direction = upper(row.StreetDirection),
    name = upper(row.StreetName),
    suffix = upper(row.StreetSuffix);
  const line = [number, direction, name, suffix].filter(Boolean).join(' ');
  if (
    !/^[1-9]\d*$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/^[A-Z]+$/.test(suffix) ||
    (direction && !/^(?:[NS]?[EW]|N|S)$/.test(direction)) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|TBD|NO ADDRESS|UNNAMED|NOT ASSIGNED|UNIT|APT|STE|SUITE|SPACE|LOT)\b/.test(
      line,
    ) ||
    line !== upper(row.CombinedAddress)
  )
    throw invalidSourceRecord;
  const source = 'source_http_request_permit';
  await writeJson(source, request);
  async function link(type, from, to) {
    await writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  }
  async function entity(key, data) {
    await writeJson(key, data);
    await link(key + '_has_source_http_request', key, source);
  }
  const item = 'property_improvement';
  // CaseOpened identifies the search day. There is no issuance or completion date.
  await entity(item, {
    permit_number: id,
    improvement_status: 'Permitted',
    ...work(row),
    completion_date: null,
    contractor_type: null,
  });
  await entity('normalized_address', {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Adams',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: direction || null,
    street_post_directional_text: null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: null,
    route_number: null,
  });
  await link('property_improvement_has_address', item, 'normalized_address');
  if (row.Parcel_) {
    if (typeof row.Parcel_ !== 'string' || !/^(?!0{13})[A-Z0-9]{13}$/.test(row.Parcel_))
      throw invalidSourceRecord;
    await entity('parcel', { parcel_identifier: row.Parcel_ });
    await link('parcel_has_property_improvement', 'parcel', item);
    const property = {
      parcel_identifier: row.Parcel_,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      subdivision: clean(row.Subdivision) || null,
    };
    if (row.BuildingUse === 'Single Family') property.property_type = 'SingleFamily';
    if (
      ['Single Family', 'Residential'].includes(row.BuildingUse) ||
      /^34 - Res\./.test(row.CensusCode)
    )
      property.property_usage_type = 'Residential';
    await entity('property', property);
    await link('property_has_property_improvement', 'property', item);
  }
  if (row.LinkToAccela) {
    const expected =
      'https://aca-prod.accela.com/ADAMSCO/Cap/CapDetail.aspx?Module=Building&TabName=Building&capID1=' +
      id.slice(3, 5) +
      'BDP&capID2=00000&capID3=' +
      id.slice(6).padStart(5, '0');
    if (row.LinkToAccela !== expected) throw invalidSourceRecord;
    await entity('file', {
      document_type: 'BuildingPermit',
      name: 'Adams County building permit ' + id,
      original_url: row.LinkToAccela,
    });
    await link('property_improvement_has_file', item, 'file');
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
