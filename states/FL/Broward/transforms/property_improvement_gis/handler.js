const endpoint =
  'https://gis.fortlauderdale.gov/arcgis/rest/services/GeneralPurpose/gisdata/MapServer/27/query';

function address(row) {
  // FULLADDR is the job site. The other address columns belong to the owner.
  const line = row.FULLADDR?.trim().replace(/\s+/g, ' ').toUpperCase();
  if (
    !line ||
    /\b(?:NONE|UNK|NOT AVAILABLE|NOT ASSIGNED|NOT PROVIDED|NO SITUS|UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|TBD|UNDETERMINED|VACANT|N\/?A|NO ADDRESS|NULL|REDACTED|WITHHELD|CONFIDENTIAL)\b/.test(
      line,
    ) ||
    /MUST UPDATE ADDRESS/i.test(row.LOCDESC)
  )
    throw invalidSourceRecord;
  const m = line.match(
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |STE |APT |SUITE )\s*([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
  );
  if (!m || !/^[A-Z0-9' -]+$/.test(m[2]) || /\b(?:UNIT|APT|STE|SUITE|BLDG)\b/.test(m[2]))
    throw invalidSourceRecord;
  const unit = m[3] || null;
  const descriptionUnit = row.LOCDESC?.trim()
    .toUpperCase()
    .match(/^(?:#|UNIT |APT |SUITE |STE )\s*([A-Z0-9-]+)/)?.[1];
  if (descriptionUnit && descriptionUnit !== unit) throw invalidSourceRecord;
  const parts = m[2].split(' ');
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffix = {
    ST: 'St',
    AVE: 'Ave',
    AV: 'Ave',
    DR: 'Dr',
    BLVD: 'Blvd',
    RD: 'Rd',
    LN: 'Ln',
    HWY: 'Hwy',
    TER: 'Ter',
    CT: 'Ct',
    PL: 'Pl',
    CIR: 'Cir',
    WAY: 'Way',
    PKWY: 'Pkwy',
    TRL: 'Trl',
    SQ: 'Sq',
  }[parts.at(-1)];
  if (suffix) parts.pop();
  if (
    !parts.length ||
    parts.some((w) => dir.test(w)) ||
    !parts.some((w) => /[A-Z1-9]/.test(w)) ||
    (!suffix && /^\d+$/.test(parts.at(-1)))
  )
    throw Error('Incomplete job site street');
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'FL',
    county_name: 'Broward',
    country_code: 'US',
  };
}
function improvement(row) {
  const types = {
    Electrical: 'Electrical',
    Plumbing: 'Plumbing',
    Residential: 'ResidentialConstruction',
    Commercial: 'CommercialConstruction',
    Mechanical: 'MechanicalHVAC',
    'Re-Roof': 'Roofing',
    Roofing: 'Roofing',
    'Window and Door': 'ExteriorOpeningsAndFinishes',
    'Boatlift-Dock-Seawall-Pile': 'DockAndShore',
    ROW: 'RightOfWayPermit',
    Fence: 'Fencing',
    Fire: 'FireProtectionSystem',
    Shutter: 'ShutterAwning',
    'Accessory Structure': 'GeneralBuilding',
    Demolition: 'Demolition',
    Pool: 'PoolSpaInstallation',
  };
  const category = row.PERMITTYPE;
  const label = row.PERMITDESC || '';
  const action = /\b(?:Replacement|Changeout|Re-Roof)\b/i.test(label)
    ? 'Replacement'
    : /\bAlteration\b/i.test(label)
      ? 'Alteration'
      : /\bAddition\b/i.test(label)
        ? 'Addition'
        : /\bRepair\b/i.test(label)
          ? 'Repair'
          : /\bNew\b/i.test(label)
            ? 'New'
            : /\bDemolition\b/i.test(label)
              ? 'Remove'
              : null;
  return {
    permit_number: row.PERMITID,
    application_received_date: new Date(row.SUBMITDT).toISOString().slice(0, 10),
    improvement_status: row.PERMITSTAT === 'Complete' ? 'Completed' : 'Permitted',
    improvement_type: /Plumbing Gas Permit/i.test(label)
      ? 'GasInstallation'
      : types[category] || null,
    improvement_action: action,
    completion_date: null,
    contractor_type: null,
  };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const req = captures[0]?.request;
  const data = JSON.parse(await readCapture('permit'));
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== endpoint ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const row = data.features[0].attributes;
  const id = row.PERMITID;
  const q = req.multiValueQueryString;
  if (
    !/^PM-\d{8}$/.test(id) ||
    input.captures.request_identifier !== id ||
    Object.keys(q).length !== 4 ||
    !Object.entries({
      where: "PERMITID = '" + id + "'",
      outFields: '*',
      returnGeometry: 'false',
      f: 'json',
    }).every(
      ([key, value]) => Array.isArray(q[key]) && q[key].length === 1 && q[key][0] === value,
    ) ||
    !Number.isSafeInteger(row.SUBMITDT) ||
    row.SUBMITDT <= 0 ||
    !['Issued', 'Complete'].includes(row.PERMITSTAT)
  )
    throw invalidSourceRecord;
  const site = address(row);
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  await writeJson('source_http_request', req);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  );
  async function emit(type, entity) {
    await writeJson(type, entity);
    await link(type + '_has_source_http_request', type, 'source_http_request');
  }
  await emit('property_improvement', improvement(row));
  await emit('normalized_address', site);
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address');
  if (row.PARCELID?.trim()) {
    if (!/^\d{6}[A-Z0-9]{2}\d{4}$/.test(row.PARCELID) || /^0+$/.test(row.PARCELID))
      throw invalidSourceRecord;
    await emit('parcel', { parcel_identifier: row.PARCELID });
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement');
  }
  await emit('file', {
    document_type: 'BuildingPermit',
    name: 'Fort Lauderdale permit ' + id,
    // Encode the wildcard in the file URI. The embedded GET remains unchanged.
    original_url:
      endpoint + '?where=PERMITID+%3D+%27' + id + '%27&outFields=%2A&returnGeometry=false&f=json',
  });
  await link('property_improvement_has_file', 'property_improvement', 'file');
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
