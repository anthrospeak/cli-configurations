const base = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
const layers = {
  RESCON: ['ODC_DEV_RESIDENTIALCONSTPERMIT_P/FeatureServer/316', 'ResidentialConstruction'],
  COMMCON: ['ODC_DEV_COMMERCIALCONSTPERMIT_P/FeatureServer/317', 'CommercialConstruction'],
  DEMO: ['ODC_DEV_DEMOLITIONPERMIT_P/FeatureServer/318', 'Demolition'],
};
function date(ms) {
  if (ms == null) return null;
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid permit date');
  return new Date(ms).toISOString().slice(0, 10);
}
function address(r) {
  const clean = (s) => s?.trim().replace(/\s+/g, ' ') || null;
  const dir = clean(r.ADDRESS_STREETDIR),
    name = clean(r.ADDRESS_STREETNAME),
    suffix = clean(r.ADDRESS_STREETTYPE);
  const unitType = clean(r.ADDRESS_UNITTYPE),
    unit = clean(r.ADDRESS_UNIT);
  // Accela also publishes the unit before the designator.
  const street = [r.ADDRESS_NUMBER, dir, name, suffix];
  const forms = [
    [unitType, unit],
    [unit, unitType],
  ].map((parts) => street.concat(parts).filter(Boolean).join(' '));
  const locationUnit = clean(r.LOCATION)?.match(
    /(?:\b(?:APT|STE|UNIT|SUITE)\b\s*#?\s*|#)([A-Z0-9-]+)\b/i,
  );
  if (
    !Number.isInteger(r.ADDRESS_NUMBER) ||
    r.ADDRESS_NUMBER <= 0 ||
    !name ||
    !/[A-Z]/i.test(name) ||
    [name, unit].some(
      (x) =>
        x &&
        /^(?:UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NONE|N\/?A|NULL|TBD|NOT ASSIGNED|VACANT|UNAVAILABLE)$/i.test(
          x,
        ),
    ) ||
    (unitType && !unit) ||
    (locationUnit && locationUnit[1].toUpperCase() !== unit?.toUpperCase()) ||
    !forms.includes(clean(r.ADDRESS))
  )
    throw invalidSourceRecord;
  // Denver's permit publication has no situs city or postal fields.
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Denver',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: String(r.ADDRESS_NUMBER),
    street_pre_directional_text: dir,
    street_name: name.toUpperCase(),
    street_suffix_type: suffix ? suffix[0].toUpperCase() + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    unit_identifier: unit,
    route_number: null,
  };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const manifest = input.captures;
  if (manifest.captures.length !== 1 || manifest.captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const req = manifest.captures[0].request;
  const data = JSON.parse(await readCapture('permit'));
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes;
  const id = r.PERMIT_NUM;
  const code = typeof id === 'string' && id.match(/^\d{4}-(RESCON|COMMCON|DEMO)-\d+$/)?.[1];
  const issued = date(r.DATE_ISSUED);
  const where = "PERMIT_NUM='" + id + "' AND DATE_ISSUED = DATE '" + issued + "'";
  if (
    !code ||
    !issued ||
    manifest.request_identifier !== id ||
    req.method !== 'GET' ||
    req.url !== base + layers[code][0] + '/query' ||
    req.multiValueQueryString?.where?.length !== 1 ||
    req.multiValueQueryString.where[0] !== where ||
    req.multiValueQueryString.outFields?.[0] !== '*'
  )
    throw invalidSourceRecord;
  const site = address(r);
  const schedule = r.SCHEDNUM;
  if (
    schedule &&
    (typeof schedule !== 'string' || !/^\d{13}$/.test(schedule) || /^0+$/.test(schedule))
  )
    throw Error('Invalid permit schedule');
  const action =
    code === 'DEMO'
      ? 'Remove'
      : { 'NEW BUILDING': 'New', ADDITION: 'Addition', 'ALTERATION/TENANT FINISH': 'Alteration' }[
          r.CLASS?.trim().toUpperCase()
        ] || null;
  const contractor = r.CONTRACTOR_NAME?.trim();
  const owner = /^HOME OWNER$/i.test(contractor);
  const closed = date(r.FINAL_DATE),
    received = date(r.DATE_RECEIVED),
    cancelled = date(r.CANCEL);
  if (
    (received && received > issued) ||
    (closed && closed < issued) ||
    (cancelled && cancelled < issued) ||
    (closed && cancelled)
  )
    throw Error('Conflicting permit dates');
  const improvement = {
    permit_number: id,
    improvement_type: action === 'Addition' ? 'BuildingAddition' : layers[code][1],
    improvement_action: action,
    application_received_date: received,
    permit_issue_date: issued,
    permit_close_date: closed,
    improvement_status: cancelled ? 'Cancelled' : closed ? 'Completed' : 'Permitted',
    completion_date: null,
    contractor_type: owner ? 'DIY' : null,
  };
  if (owner) improvement.is_owner_builder = true;
  if (Number.isFinite(r.PERMIT_FEE)) improvement.fee = r.PERMIT_FEE;
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to + '_' + type });
  }
  await writeJson('source_http_request_permit', req);
  async function emit(type, data) {
    await writeJson(type, data);
    await link(type + '_has_source_http_request', type, 'source_http_request_permit');
  }
  await emit('normalized_address', site);
  await emit('property_improvement', improvement);
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address');
  if (schedule) {
    await emit('parcel', { parcel_identifier: schedule });
    await emit('property', {
      parcel_identifier: schedule,
      property_legal_description_text: null,
      property_type: 'LandParcel',
    });
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement');
    await link('property_has_property_improvement', 'property', 'property_improvement');
  }
  if (/\b(?:INC|LLC|CORP|CORPORATION|COMPANY|LTD)\b/i.test(contractor)) {
    await emit('company', { name: contractor, sunbiz_document_number: null });
    await link('property_improvement_has_contractor', 'property_improvement', 'company');
  }
  await emit('file', {
    name: 'Denver permit ' + id,
    original_url:
      req.url +
      '?where=' +
      encodeURIComponent(where).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=true&outSR=4326&f=json',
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
