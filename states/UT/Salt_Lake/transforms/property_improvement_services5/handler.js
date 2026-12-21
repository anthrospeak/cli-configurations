// Greater Salt Lake Municipal Services District, Flood Zone Building Permits.
// 0 and 2 are overlapping Cityworks views. 1 is the E360 archive.
const base =
  'https://services5.arcgis.com/vAN1UOB7DAkfLV82/arcgis/rest/services/Flood_Zone_Building_Permits_WFL1/FeatureServer/';
const url = (n) => base + n + '/query';
const cols = (n) => [
  n === 2 ? 'OBJECTID_1' : 'OBJECTID',
  n === 1 ? 'permitNumber' : 'CaseNumber',
  n === 1 ? 'datePermitIssued' : 'DateIssued',
];
const day = 86400000;
// Utah local civil days in this archive follow the US Mountain rules since 2007.
function offset(t, local) {
  const y = new Date(t).getUTCFullYear();
  if (!Number.isSafeInteger(t) || y < 2007 || y > 2099)
    throw Error('Invalid permit date');
  function sunday(m, d, h) {
    const x = Date.UTC(y, m, d, local ? 0 : h);
    return x + ((7 - new Date(x).getUTCDay()) % 7) * day;
  }
  return (t >= sunday(2, 8, 9) && t < sunday(10, 1, 8) ? 6 : 7) * 3600000;
}
function date(t) {
  return new Date(t - offset(t, false)).toISOString().slice(0, 10);
}
function row(n, a) {
  const [k, p, t] = cols(n);
  if (
    !Number.isSafeInteger(a[k]) ||
    a[k] < 1 ||
    typeof a[p] !== 'string' ||
    !(n === 1 ? /^[1-9]\d{5}$/ : /^[A-Z]{3}\d{2}-\d{4}$/).test(a[p])
  )
    throw Error('Missing permit key');
  return {
    request_identifier: String(a[k]),
    layer: String(n),
    permit_number: a[p],
    issue_date: date(a[t]),
  };
}
function selector(input) {
  const n = Number(input?.layer);
  if (
    !input ||
    Array.isArray(input) ||
    !['0', '1', '2'].includes(input.layer) ||
    Object.keys(input).length !== 4 ||
    typeof input.request_identifier !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(input.request_identifier) ||
    typeof input.permit_number !== 'string' ||
    !(n === 1 ? /^[1-9]\d{5}$/ : /^[A-Z]{3}\d{2}-\d{4}$/).test(
      input.permit_number,
    ) ||
    typeof input.issue_date !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(input.issue_date)
  )
    throw Error('Expected unchanged listed permit');
  const [k, p] = cols(n);
  return (
    k +
    '=' +
    input.request_identifier +
    ' AND ' +
    p +
    "='" +
    input.permit_number +
    "'"
  );
}
function query(where, fields) {
  return {
    where: [where],
    outFields: [fields],
    returnGeometry: ['false'],
    f: ['json'],
  };
}
function detail(n, data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes;
  if (n === 1) {
    if (
      !a.referenceNo ||
      a.referenceNo !== a.permitNumber ||
      !a.siteApn ||
      a.apn !== a.siteApn ||
      !/^\d{2}-\d{2}-\d{3}-\d{3}-\d{4}$/.test(a.siteApn) ||
      !/[1-9]/.test(a.siteApn) ||
      !a.siteAddress ||
      a.siteAddress !== a.address ||
      // A rejected submission may later be approved and issued.
      (a.D_wasRejected === 1 &&
        !(
          a.state === 'Project Complete' &&
          a.isClosed === 1 &&
          a.submittalApproved > 0 &&
          a.submittalApproved <= a.datePermitIssued &&
          a.dateCoOIssued >= a.datePermitIssued
        ))
    )
      throw invalidSourceRecord;
  } else if (
    a.IsIssued !== 1 ||
    a.CaseGroup !== 'Building' ||
    !/^BP-/.test(a.CaseType) ||
    !a.Location ||
    (n === 2 && (a.Case_Number !== a.CaseNumber || a.Location_1 !== a.Location))
  )
    throw invalidSourceRecord;
  return a;
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WAY: 'Way',
    TERRACE: 'Ter',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'UT') {
  const grid = /^[1-9]\d{0,4}$/.test(name) && /^[NSEW]$/.test(post) && !type;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!/[A-Z]/.test(name) && !grid) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type &&
      !grid &&
      !/^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (typeof a.street !== 'string') throw invalidSourceRecord;
  if (/[,;&/]|[\r\n]/.test(a.street))
    throw invalidSourceRecord;
  const line = clean(a.street).replace(/\.(?= |$)/g, '');
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;

  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Salt Lake',
  };
}

function improvement(n, a, key) {
  const e = n === 1,
    desc = clean(e ? a.projectType : a.CaseTypeDesc),
    title = clean(e ? a.projectName : a.CaseName);
  const types = [
    [/SOLAR|PHOTOVOLTAIC/, 'Solar'],
    [/REROOF|ROOF COVERING/, 'Roofing'],
    [/FURNACE|AIR CONDITIONER/, 'MechanicalHVAC'],
    [/WATER HEATER/, 'Plumbing'],
    [/POWER|SERVICE UPGRADE|NEW SERVICE/, 'Electrical'],
    [/WINDOW|EXTERIOR FINISH/, 'ExteriorOpeningsAndFinishes'],
    [/ADDITION/, 'BuildingAddition'],
    [/DEMOLITION/, 'Demolition'],
    [/GRADING/, 'SiteDevelopment'],
    [/RESIDENTIAL/, 'ResidentialConstruction'],
    [/COMMERCIAL/, 'CommercialConstruction'],
  ];
  const type =
    types.find(([re]) => re.test(desc))?.[1] ||
    (/WATER HEATER/.test(title)
      ? 'Plumbing'
      : /TEMP POWER/.test(title)
        ? 'Electrical'
        : 'GeneralBuilding');
  const action = /REROOF|REPLACEMENT/.test(desc)
    ? 'Replacement'
    : /REMODEL|SERVICE UPGRADE|MODIFICATIONS/.test(desc)
      ? 'Alteration'
      : /ADDITION/.test(desc)
        ? 'Addition'
        : /DEMOLITION/.test(desc)
          ? 'Remove'
          : /NEW SERVICE/.test(desc)
            ? 'New'
            : null;
  const application = e ? a.applicationSubmitted : a.DateAccepted;
  if (application != null && date(application) > key.issue_date)
    throw invalidSourceRecord;
  const complete = e && a.state === 'Project Complete';
  const result = {
    permit_number: key.permit_number,
    permit_issue_date: key.issue_date,
    application_received_date: application == null ? null : date(application),
    improvement_type: type,
    improvement_action: action,
    improvement_status: complete
      ? 'Completed'
      : e && a.state === 'Project Expired'
        ? null
        : 'Permitted',
    completion_date: null,
    contractor_type: null,
  };
  if (e && a.isClosed === 1 && a.endDate != null) {
    const close = date(a.endDate);
    if (close < key.issue_date) throw Error('Closure predates issuance');
    result.permit_close_date = close;
  }
  if (e && [0, 1].includes(a.ownerBuilder))
    result.is_owner_builder = Boolean(a.ownerBuilder);
  return result;
}
async function mapPreparedRecord(ctx) {
  const [c, ...extra] = ctx.input.captures.captures;
  const req = c?.request,
    n = [0, 1, 2].find((i) => url(i) === req?.url);
  if (
    extra.length ||
    n === undefined ||
    c.name !== 'permit' ||
    c.type !== 'json' ||
    c.path !== 'captures/permit.json' ||
    req.method !== 'GET' ||
    Object.keys(req).length !== 3 ||
    !ctx.input.capture_documents.permit
  )
    throw invalidSourceRecord;
  const a = detail(n, JSON.parse(await ctx.readCapture('permit'))),
    key = row(n, a),
    where = selector(key),
    q = req.multiValueQueryString,
    expected = query(where, '*');
  if (
    Object.keys(q).length !== 4 ||
    Object.keys(expected).some(
      (k) =>
        !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    ) ||
    (ctx.input.captures.request_identifier != null &&
      ctx.input.captures.request_identifier !== key.request_identifier)
  )
    throw invalidSourceRecord;
  const fields =
    n === 1 ? [a.siteAddress, a.city, a.zip] : a.Location.split(',').map(clean);
  const [street, city, zip] = fields;
  if (
    fields.length !== 3 ||
    !/^84[01]\d\d$/.test(zip) ||
    !city ||
    invalid.test(clean(city))
  )
    throw Error('Invalid permit location');
  if (n === 1 && clean(a.Match_addr) !== fields.map(clean).join(', '))
    throw Error('Conflicting location');
  const site = siteOf({
    street,
    city: clean(city) === 'UNINCORPORATED' ? null : city,
    zip,
  });
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  const source = 'source_http_request',
    item = 'property_improvement';
  async function emit(name, data) {
    await ctx.writeJson(name, data);
    await link(name + '_has_source_http_request', name, source);
    return name;
  }
  await ctx.writeJson(source, req);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents.permit,
  );
  await emit(item, improvement(n, a, key));
  await link(
    'property_improvement_has_address',
    item,
    await emit('normalized_address', site),
  );
  if (n === 1) {
    const parcel_identifier = a.siteApn;
    await link(
      'parcel_has_property_improvement',
      await emit('parcel', { parcel_identifier }),
      item,
    );
    const property = {
      parcel_identifier,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    };
    if (/^Residential:/.test(a.projectType))
      property.property_usage_type = 'Residential';
    if (/^Commercial:/.test(a.projectType))
      property.property_usage_type = 'Commercial';
    await link(
      'property_has_property_improvement',
      await emit('property', property),
      item,
    );
    if (a.numStories > 0)
      await link(
        'property_improvement_has_structure',
        item,
        await emit('structure', {
          ...{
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
          },
          number_of_stories: a.numStories,
        }),
      );
  }
  const original_url =
    req.url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replaceAll("'", '%27')
            .replaceAll('*', '%2A'),
      )
      .join('&');
  await link(
    'property_improvement_has_file',
    item,
    await emit('file', {
      name: 'Greater Salt Lake MSD building permit ' + key.permit_number,
      document_type: 'BuildingPermit',
      original_url,
    }),
  );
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
