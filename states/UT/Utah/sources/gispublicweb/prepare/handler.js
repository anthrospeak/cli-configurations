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
    throw Error('Missing, conflicting or unsupported address');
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
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    (a.city && a.city !== 'PROVO')
  )
    throw Error('Unsupported Utah situs');
  const line = clean(a.street)
    .replace(/\.(?= |$)/g, '')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)$/, (word) => word[0]);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw Error('Conflicting site units');
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw Error('Ambiguous site unit');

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
    county_name: 'Utah',
  };
}

const endpoint =
  'https://gispublicweb.provo.gov/arcgis/rest/services/DevServ/CurrentProjects/MapServer/1/query';
const prefix = 'xxClient_BP_Applications_View_';
const issued = prefix + 'dateIssued',
  number = prefix + 'PermitNumber';
const isDate = (d) =>
  typeof d === 'string' &&
  /^20\d\d-\d\d-\d\d$/.test(d) &&
  new Date(d).toISOString().slice(0, 10) === d;
const isPermit = (n) => typeof n === 'string' && /^PR[A-Z0-9]{5,24}$/.test(n);
function localDay(time) {
  // Provo GIS publishes dates in Mountain time. The US DST rule changed in 2007.
  if (!Number.isSafeInteger(time) || time < Date.UTC(2007, 0, 1))
    throw Error('Unsupported permit timestamp');
  const y = new Date(time).getUTCFullYear();
  const sunday = (m, d) =>
    d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7);
  const dst =
    time >= Date.UTC(y, 2, sunday(2, 8), 9) &&
    time < Date.UTC(y, 10, sunday(10, 1), 8);
  return new Date(time - (dst ? 6 : 7) * 3600000).toISOString().slice(0, 10);
}
function listing(a) {
  const permit = a[number],
    date = localDay(a[issued]);
  if (!isPermit(permit) || !isDate(date))
    throw Error('Malformed issued permit');
  return { request_identifier: permit, issue_date: date };
}
function features(data) {
  if (data.error || !Array.isArray(data.features) || data.exceededTransferLimit)
    throw Error('Incomplete permit query. Use a narrower date range.');
  return data.features.map((f) => f.attributes);
}
function query(where, fields = '*') {
  return {
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  };
}
function byNumber(n) {
  return query(number + " = '" + n + "'");
}
function detail(data, input) {
  const [a, ...more] = features(data);
  if (
    !a ||
    more.length ||
    a[number] !== input.request_identifier ||
    listing(a).issue_date !== input.issue_date
  )
    throw Error('Missing, duplicated or changed permit');
  const street = clean(a.ADDRESS_ADDRESS);
  if (!street) throw Error('Missing permit site');
  const full = clean(a[prefix + 'streetAddress']);
  let city = '',
    zip = null;
  if (full) {
    const m = /^(.+?),\s*([A-Z ]+),\s*UT(?: (\d{5}(?:-\d{4})?))?$/.exec(full);
    if ((m?.[1] ?? full) !== street)
      throw Error('Conflicting permit street or unit');
    if (m) {
      city = m[2];
      zip = m[3] ?? null;
      if (city !== 'PROVO' || (zip && !/^8460[1-6]/.test(zip)))
        throw Error('Conflicting permit locality');
    }
  }
  const site = siteOf({ street, city, zip });
  const type = clean(a[prefix + 'Type']),
    use = a[prefix + 'BuildingUse'];
  const status = a[prefix + 'Status'];
  const opened = a[prefix + 'dateEntered'],
    closed = a[prefix + 'dateFinalized'];
  const permit = {
    permit_number: a[number],
    permit_issue_date: input.issue_date,
    application_received_date: opened == null ? null : localDay(opened),
    permit_close_date: closed == null ? null : localDay(closed),
    improvement_status:
      status === 'Permit(s) Issued'
        ? 'Permitted'
        : /^(?:Finaled|Finalized|Completed|Closed)$/.test(status)
          ? 'Completed'
          : /cancel|void/i.test(status)
            ? 'Cancelled'
            : null,
    improvement_type: /ELECTRIC/.test(type)
      ? 'Electrical'
      : /MECHANICAL|HVAC/.test(type)
        ? 'MechanicalHVAC'
        : /PLUMB/.test(type)
          ? 'Plumbing'
          : /SOLAR/.test(type)
            ? 'Solar'
            : /DEMOLITION/.test(type)
              ? 'Demolition'
              : /ROOF/.test(type)
                ? 'Roofing'
                : /ADDITION/.test(type)
                  ? 'BuildingAddition'
                  : /FIRE (?:ALARM|SPRINKLER)/.test(type)
                    ? 'FireProtectionSystem'
                    : /POOL|SPA\b/.test(type)
                      ? 'PoolSpaInstallation'
                      : /REBUILD|GARAGE|CONSTRUCTION|REMODEL|ALTERATION|FINISH|BUILDING/.test(
                            type,
                          )
                        ? use === 'COM'
                          ? 'CommercialConstruction'
                          : ['SFR', 'TFR', 'MFR'].includes(use)
                            ? 'ResidentialConstruction'
                            : 'GeneralBuilding'
                        : null,
    improvement_action: /NEW CONSTRUCTION/.test(type)
      ? 'New'
      : /ADDITION/.test(type)
        ? 'Addition'
        : /REMODEL|ALTERATION/.test(type)
          ? 'Alteration'
          : /DEMOLITION/.test(type)
            ? 'Remove'
            : /REPLACE/.test(type)
              ? 'Replacement'
              : /REPAIR/.test(type)
                ? 'Repair'
                : null,
    ...(/DISASTER/.test(type) ? { is_disaster_recovery: true } : {}),
    completion_date: null,
    contractor_type: null,
  };
  if (
    !permit.improvement_type ||
    permit.application_received_date > input.issue_date ||
    (permit.permit_close_date && permit.permit_close_date < input.issue_date)
  )
    throw Error('Unclassified permit or conflicting dates');
  const contractor = a[prefix + 'ContractorName']?.trim();
  return {
    site,
    permit,
    company:
      contractor &&
      /\b(?:LLC|INC|CORP|COMPANY|LTD|HOMES|BUILDERS|CONSTRUCTION)\.?$/i.test(
        contractor,
      ) &&
      !invalid.test(clean(contractor))
        ? contractor
        : null,
  };
}
export async function list({ from, to, params, tools }) {
  if (
    !isDate(from) ||
    !isDate(to) ||
    from > to ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected issue dates only');
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const where =
    issued + " >= DATE '" + from + "' AND " + issued + " < DATE '" + next + "'";
  const r = await tools.http.request(query(where, number + ',' + issued));
  if (r.status !== 200) throw Error('Provo list HTTP ' + r.status);
  const unique = new Map();
  for (const row of features(r.json()).map(listing)) {
    if (
      row.issue_date < from ||
      row.issue_date > to ||
      (unique.has(row.request_identifier) &&
        unique.get(row.request_identifier).issue_date !== row.issue_date)
    )
      throw Error('Conflicting issuance');
    unique.set(row.request_identifier, row);
  }
  const rows = [...unique.values()];
  return rows.sort((a, b) =>
    a.request_identifier < b.request_identifier ? -1 : 1,
  );
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {})
      .sort()
      .join() !== 'issue_date,request_identifier' ||
    !isDate(input.issue_date) ||
    !isPermit(input.request_identifier)
  )
    throw Error('Expected unchanged Provo permit listing');
  const r = await tools.http.request(byNumber(input.request_identifier));
  if (r.status !== 200) throw Error('Provo permit HTTP ' + r.status);
  detail(r.json(), input);
  await tools.capture.save('permit-' + input.issue_date, r);
}
