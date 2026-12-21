// Habersham County, GA, public parcel polygons. Only PhysAddress is situs.
// The gap after the map number is significant. Keep it in both query and output.
const url =
  'http://wfs.schneidercorp.com/arcgis/rest/services/HabershamCountyGA_WFS/MapServer/4/query';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)\d{3}[ A-Z]\d{3}(?:[A-Z]?\d{1,3}|[A-Z])?$/.test(id);
const query = (id) => ({
  where: ["Parcel_PAR = '" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
// ArcGIS returns numeric metadata. Never round unsafe IDs or use them as APNs.
function validMetadataId(value) {
  return typeof value === 'string'
    ? /^0*[1-9]\d*$/.test(value)
    : Number.isSafeInteger(value) && value > 0;
}
function sale(a) {
  // SaleYr is a secondary year check. A transfer may lack a book or page.
  if (
    !['DeedD', 'SaleM', 'SaleY', 'SaleP'].every(
      (key) => Object.hasOwn(a, key),
    ) ||
    [a.DeedD, a.DeedB, a.DeedP].some((x) => x != null && typeof x !== 'string')
  )
    throw new InvalidEvidence('INVALID_TRANSFER_FIELDS');
  if (
    (a.DeedD === null || a.DeedD === '') &&
    (a.SaleM === null || a.SaleM === 0) &&
    (a.SaleY === null || a.SaleY === 0) &&
    (a.SaleYr == null || a.SaleYr === 0) &&
    (a.SaleP === null || a.SaleP === 0) &&
    !clean(a.DeedB) &&
    !clean(a.DeedP)
  ) {
    return null;
  }
  const d = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(a.DeedD);
  if (
    !d ||
    +d[1] !== a.SaleM ||
    +d[3] !== a.SaleY ||
    (a.SaleYr != null && a.SaleYr !== a.SaleY)
  )
    throw new InvalidEvidence('CONFLICTING_TRANSFER_DATE');
  const date = d[3] + '-' + d[1].padStart(2, '0') + '-' + d[2].padStart(2, '0');
  if (
    date <= '1900-01-01' ||
    date === '1970-01-01' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    date > new Date().toISOString().slice(0, 10) ||
    (a.SaleP !== null && (!Number.isSafeInteger(a.SaleP) || a.SaleP < 0))
  )
    throw new InvalidEvidence('INVALID_DEED_DATE_OR_PRICE');
  const book = clean(a.DeedB),
    page = clean(a.DeedP);
  const deed = {};
  for (const [k, x] of Object.entries({ book, page })) {
    if (x && !/^0+$/.test(x)) {
      if (!/^[0-9A-Z-]+$/.test(x) || invalid.test(x))
        throw new InvalidEvidence('INVALID_DEED_REFERENCE');
      deed[k] = x;
    }
  }
  let count;
  // Compare within this layer using counts only. Padded and unpadded deed
  // references coexist. A repeated date/amount can also signal a bulk transfer.
  if (
    a.SaleP > 0 &&
    /^\d{1,5}$/.test(deed.book) &&
    /^\d{1,4}$/.test(deed.page) &&
    !/\b(?:MULTI|MULTIPLE|BULK|PACKAGE|COMBINED|ASSEMBLAGE|OTHER PARCELS|PARCELS|TRACTS|LOTS)\b/i.test(
      a.Comment || '',
    )
  ) {
    const variants = (value, width) => {
      const v = value.replace(/^0+(?=\d)/, ''),
        set = new Set();
      for (let n = v.length; n <= width; n++) {
        set.add(v.padStart(n, '0'));
        set.add(v.padStart(n, '0').padEnd(width, ' '));
      }
      return [...set].map((x) => "'" + x + "'").join(',');
    };
    const dates = [
      ...new Set(
        [d[1], String(+d[1]), d[1].padStart(2, '0')].flatMap((m) =>
          [d[2], String(+d[2]), d[2].padStart(2, '0')].map(
            (day) => "'" + m + '/' + day + '/' + d[3] + "'",
          ),
        ),
      ),
    ];
    count = {
      where: [
        `(DeedB IN (${variants(book, 5)}) AND DeedP IN (${variants(page, 4)})) OR (DeedD IN (${dates.join(',')}) AND SaleP=${a.SaleP})`,
      ],
      returnCountOnly: ['true'],
      f: ['json'],
    };
  }
  return { date, deed, count };
}
function coverage(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1 ||
    data.features
  )
    throw new InvalidEvidence('INVALID_SALE_COUNT');
  return data.count;
}
function unpack(data, id) {
  const feature = data.features?.[0],
    a = feature?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    !a ||
    a.Parcel_PAR !== id ||
    a.Parcel !== id ||
    !validMetadataId(a.OBJECTID) ||
    !validMetadataId(a.AccountNo) ||
    typeof a.PhysAddress !== 'string' ||
    /[\r\n]/.test(a.PhysAddress)
  )
    throw new InvalidEvidence('INVALID_GIS_PARCEL');
  const rings = feature.geometry?.rings;
  if (
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (r) =>
        !Array.isArray(r) ||
        r.length < 4 ||
        r.some(
          (p) =>
            !Array.isArray(p) ||
            !Number.isFinite(p[0]) ||
            !Number.isFinite(p[1]) ||
            p[0] < -83.682 ||
            p[0] > -83.338 ||
            p[1] < 34.431 ||
            p[1] > 34.828,
        ) ||
        r[0][0] !== r.at(-1)[0] ||
        r[0][1] !== r.at(-1)[1],
    )
  )
    throw new InvalidEvidence('INVALID_PARCEL_POLYGON');
  const site = siteAddress({
    street: a.PhysAddress,
    city: null,
    zip: null,
    state: 'GA',
  });
  const fields = {
    parcel_identifier: a.Parcel,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const usage = {
    R: 'Residential',
    I: 'Industrial',
    C: 'Commercial',
    A: 'Agricultural',
  };
  if (Object.hasOwn(usage, a.Class))
    fields.property_usage_type = usage[a.Class];
  if (clean(a.ZoningCode) && !invalid.test(clean(a.ZoningCode)))
    fields.zoning = clean(a.ZoningCode);
  if (
    a.LglLndUnit !== null &&
    (!Number.isFinite(a.LglLndUnit) || a.LglLndUnit < 0)
  )
    throw new InvalidEvidence('INVALID_LAND_AREA');
  return { a, rings, site, fields, transfer: sale(a) };
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|UNKN|UNSPECIFIED|UNDEVELOPED|UNLOCATED|NO SITUS|NOT ON FILE|NOT LISTED|TO BE DETERMINED|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WY: 'Way',
    AV: 'Ave',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /\b\d+ +(?:[A-Z]+ +)*(?:RD|ST|AVE|DR|LN|CT|CIR|WAY)\b/.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|TRACT|SPACE|APARTMENT|FLOOR|ROOM|RM|P O B|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:GA |US |STATE |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(
        name,
      )) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw new InvalidEvidence('INVALID_ADDRESS');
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
      /^(?:GA |US |STATE |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(a) {
  const line = clean(a.street);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line))
    throw new InvalidEvidence('AMBIGUOUS_HIGHWAY_OR_UNIT');
  const inline = marker.exec(line);
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  const site = {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Habersham',
  };
  return site;
}
function writer({ writeRelationship, writeJson, input }, capture) {
  const req = 'source_http_request';
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  async function entity(type, data, index = '') {
    const name = type + index;
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }
  async function property(fields, site, name, original_url) {
    await writeJson(req, capture.request);
    const doc = input.capture_documents?.[capture.name];
    await link('source_http_request_has_source_document', req, doc);
    await entity('property', fields);
    await link(
      'property_has_address',
      'property',
      await entity('normalized_address', site),
    );
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    );
  }
  return { property, link, entity };
}

// Only explicit evidence failures become record decisions. Host failures propagate.
class InvalidEvidence extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}
class CaptureBusy extends Error {}

function inspect({ input, readCaptureBytes }) {
  const captures = input.captures?.captures;
  if (!Array.isArray(captures) || captures.some((x) => !x?.name))
    throw new InvalidEvidence('INVALID_CAPTURE_LIST');
  const c = captures.find((x) => x.name === 'record');
  const count = captures.find((x) => x.name === 'count');

  function read(capture, name, expected) {
    const request = capture?.request;
    const query = request?.multiValueQueryString;
    if (
      capture?.name !== name ||
      request?.method !== 'GET' ||
      request.url !== url ||
      request.body != null ||
      !query ||
      Object.keys(query).length !== Object.keys(expected).length ||
      Object.entries(expected).some(
        ([k, v]) =>
          !Array.isArray(query[k]) || query[k].length !== 1 || query[k][0] !== v[0],
      )
    )
      throw new InvalidEvidence('CAPTURE_REQUEST_MISMATCH');

    let bytes;
    try {
      bytes = readCaptureBytes(name);
    } catch (error) {
      if (error?.code === 'EAGAIN' || error?.code === 'EBUSY')
        throw new CaptureBusy();
      throw error;
    }
    const text = bytes.toString();
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError)
        throw new InvalidEvidence('INVALID_CAPTURE_JSON');
      throw error;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new InvalidEvidence('INVALID_CAPTURE_BODY');
    return data;
  }

  const q = c?.request?.multiValueQueryString;
  const id = /^Parcel_PAR = '([0-9A-Z ]+)'$/.exec(q?.where?.[0])?.[1];
  if (!valid(id)) throw new InvalidEvidence('INVALID_PARCEL_QUERY');
  const requested = input.captures.request_identifier;
  if (requested != null && requested !== id)
    throw new InvalidEvidence('PARCEL_ID_MISMATCH');
  const { a, site, rings, fields, transfer } = unpack(
    read(c, 'record', query(id)),
    id,
  );
  if (captures.length !== (transfer?.count ? 2 : 1))
    throw new InvalidEvidence('CAPTURE_COUNT_MISMATCH');
  const unique =
    transfer?.count && coverage(read(count, 'count', transfer.count)) === 1;
  const href =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replaceAll('*', '%2A').replace(/'/g, '%27'),
      )
      .join('&');
  // Parcel centroid, not a rooftop or entrance. Translate the origin first
  // for precision, retaining signed ring areas so holes subtract.
  const [ox, oy] = rings[0][0];
  let twiceArea = 0,
    dx = 0,
    dy = 0;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const x = ring[i - 1][0] - ox,
        y = ring[i - 1][1] - oy,
        u = ring[i][0] - ox,
        v = ring[i][1] - oy;
      const cross = x * v - u * y;
      twiceArea += cross;
      dx += (x + u) * cross;
      dy += (y + v) * cross;
    }
  }
  if (!twiceArea) throw new InvalidEvidence('DEGENERATE_PARCEL');
  const latitude = oy + dy / (3 * twiceArea),
    longitude = ox + dx / (3 * twiceArea);
  if (
    latitude < 34.431 ||
    latitude > 34.828 ||
    longitude < -83.682 ||
    longitude > -83.338
  )
    throw new InvalidEvidence('INVALID_PARCEL_CENTROID');
  // Name1 and Name2 are current owners, not necessarily the grantees of the last deed.
  function owners() {
    const first = clean(a.Name1),
      second = clean(a.Name2);
    if (
      !first ||
      (second && !first.endsWith(' &')) ||
      (!second && first.endsWith(' &'))
    )
      return [];
    const line = clean(first + ' ' + second);
    if (
      invalid.test(line) ||
      /\b(?:HEIRS|TRUST|TRUSTEE|TR|ESTATE|ET AL|EST|ETAL|ATTN|C\/O|LIFE|DBA|AGENT|EXECUTOR)\b/.test(
        line,
      )
    )
      return [];
    if (
      !/[&/]/.test(line) &&
      /\b(?:LLC|INC|CORPORATION|CORP|LLP|LP|LTD|COMPANY)\.?$/.test(line)
    )
      return [['company', { name: line, sunbiz_document_number: null }]];
    if (
      /\b(?:LLC|INC|CORP|AND|LLP|LP|LTD|COMPANY|CORPORATION|CO|HOLDINGS|BANK|ASSOCIATION|PROPERTIES|INVESTMENTS|GROUP|PARTNERS|LAND|ENTERPRISES|COUNTY|CITY|REALTY|CHURCH|SCHOOL|HOMES|STATE|GOVERNMENT|FOUNDATION|BOARD|AUTHORITY|SERVICES|INDUSTRIES|PUBLIC|JR|SR|II|III|IV|DR|MR|MRS)\b/.test(
        line,
      )
    )
      return [];
    const title = (x) =>
      x.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase());
    const result = [];
    for (const part of line.split(' & ')) {
      const m = /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: ([A-Z][A-Z'-]*))?$/.exec(
        part,
      );
      if (!m) return [];
      result.push([
        'person',
        {
          last_name: title(m[1]),
          first_name: title(m[2]),
          middle_name: m[3] ? title(m[3]) : null,
          prefix_name: null,
          suffix_name: null,
          birth_date: null,
          veteran_status: null,
          us_citizenship_status: null,
        },
      ]);
    }
    return result;
  }
  function mailing() {
    if (
      !a.Address ||
      clean(a.MailAddress2) ||
      !clean(a.City) ||
      !/^[A-Z]{2}$/.test(a.State) ||
      !/^(?!00000)\d{5}(-\d{4})?$/.test(a.ZipCode)
    )
      return null;
    try {
      const mail = siteAddress({
        street: a.Address,
        city: a.City,
        state: a.State,
        zip: a.ZipCode,
      });
      delete mail.county_name;
      return mail;
    } catch (error) {
      if (error instanceof InvalidEvidence) return null;
      throw error;
    }
  }
  const parties = owners(),
    mail = mailing();
  return {
    c,
    count,
    a,
    site,
    fields,
    transfer,
    unique,
    href,
    latitude,
    longitude,
    rings,
    parties,
    mail,
  };
}

export async function handler(ctx) {
  if (ctx.input.captures?.version != null && ctx.input.captures.version !== 2)
    return ctx.block('UNSUPPORTED_CAPTURE_VERSION');
  let evidence;
  try {
    evidence = inspect(ctx);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.reason);
    if (error instanceof CaptureBusy) return ctx.retry('CAPTURE_READ_BUSY');
    throw error;
  }
  const docs = ctx.input.capture_documents;
  if (!docs?.record || (evidence.count && !docs.count))
    return ctx.block('EMBED_CAPTURES_REQUIRED');

  const {
    c,
    count,
    a,
    site,
    fields,
    transfer,
    unique,
    href,
    latitude,
    longitude,
    rings,
    parties,
    mail,
  } = evidence;
  const { property, link, entity } = writer(ctx, c);
  await property(fields, site, 'Habersham County GA GIS — Parcels', href);
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      latitude,
      longitude,
      lot: null,
      township: null,
      range: null,
      section: null,
      block: null,
    }),
  );
  if (transfer) {
    const facts = { ownership_transfer_date: transfer.date };
    if (unique) facts.purchase_price_amount = a.SaleP;
    const sale = await entity('sales_history', facts);
    await link('property_has_sales_history', 'property', sale);
    if (count) {
      const doc = ctx.input.capture_documents?.count,
        req = 'source_http_request_count';
      await ctx.writeJson(req, count.request);
      await link('source_http_request_has_source_document', req, doc);
      await link('sales_history_has_source_http_request', sale, req);
    }
    if (Object.keys(transfer.deed).length) {
      const deed = await entity('deed', transfer.deed);
      await link('sales_history_has_deed', sale, deed);
      await link('deed_has_file', deed, 'file');
    }
  }
  const parcel = await entity('parcel', { parcel_identifier: a.Parcel });
  await link('property_has_parcel', 'property', parcel);
  // One polygon field cannot represent holes or disjoint parcels.
  if (rings.length === 1) {
    const polygon = rings[0].map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }));
    await link(
      'parcel_has_geometry',
      parcel,
      await entity('geometry', { polygon }),
    );
  }
  if (a.LglLndType === 'AC' && a.LglLndUnit > 0) {
    // Strip the binary32 promotion noise in the GIS acreage field.
    const acres = Number(a.LglLndUnit.toPrecision(7));
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type:
          acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560) || null,
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      }),
    );
  }
  if (parties.length && mail) await entity('normalized_address', mail, '_mail');
  for (const [i, [kind, details]] of parties.entries()) {
    const owner = await entity(kind, details, '_owner_' + i);
    await link(kind + '_has_property', owner, 'property');
    if (mail)
      await link(
        kind + '_has_mailing_address',
        owner,
        'normalized_address_mail',
      );
  }
}
