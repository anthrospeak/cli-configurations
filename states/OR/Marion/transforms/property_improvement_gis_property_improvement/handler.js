// Marion County Public Works. Layers 0–3 use issue dates, driveway records use final dates.
const root = "https://gis.co.marion.or.us/arcgis/rest/services/Public/";
const layers = [
  "Residential",
  "Manufactured",
  "Commercial",
  "Permit",
  "Driveway",
];
const url = (i) =>
  root +
  (i === 4
    ? "PublicWorksPermits/MapServer/0"
    : "WildfirePermits/MapServer/" + i) +
  "/query";
const field = (i) => (i === 4 ? "FINALEDDATE" : "ISSUEDATE");
const valid = (s) =>
  typeof s === "string" &&
  /^20\d\d-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const identifier = (s) =>
  typeof s === "string" && /^555-\d{2}-\d{6}-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(s);
function day(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms < Date.UTC(2000, 0, 1) ||
    ms > Date.now() + 86400000
  )
    throw invalidSourceRecord;
  return new Date(ms).toISOString().slice(0, 10);
}
function query(i, from, to, id) {
  const col = field(i);
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  let where =
    col + " >= DATE '" + from + "' AND " + col + " < DATE '" + end + "'";
  if (i === 4)
    where += " AND STATUS='Finaled' AND UPPER(SPEC_TEXT) LIKE '%DRIVEWAY%'";
  if (id) where += " AND PERMIT_ID='" + id + "'";
  return {
    where: [where],
    outFields: ["*"],
    returnGeometry: ["false"],
    f: ["json"],
  };
}
function records(j) {
  if (j.error || j.exceededTransferLimit || !Array.isArray(j.features))
    throw invalidSourceRecord;
  return j.features.map((f) => f.attributes);
}
function site(r) {
  const s = (r.SITUS || "").trim().toUpperCase().replace(/\s+/g, " ");
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|SQ|ALY|PASS|RDG|VW|GLN|PARK|PT|CV|BND|HTS|RUN)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:# ?|APT |UNIT |SPC |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      s,
    );
  const city = (r.City || "").trim().toUpperCase();
  if (
    !m ||
    /^9{5}/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /^[-0]+$/.test(m[6]) ||
    (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|BLDG|LOT|UNIT|SPC|APT|STE|SUITE|BOX|X+|ADDRESS|UNKNOWN|UNK|UNNAMED|NO NAME|NONE|NULL|UNAVAILABLE|UNASSIGNED|NOT ASSIGNED|NOT APPLICABLE|NA|TBD|TBA|PENDING|WITHHELD|REDACTED|CONFIDENTIAL|VACANT|MULTIPLE|VARIOUS|UNDETERMINED|NOT AVAILABLE|UNADDRESSED|MISSING|NONAME|INVALID)\b/.test(
      [m[3], m[6], city].join(" ").replaceAll(".", ""),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city || null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    county_name: "Marion",
    state_code: "OR",
    country_code: "US",
  };
}
function eligible(r, i) {
  return i === 4
    ? r.STATUS === "Finaled" &&
        /\bdriveway\b/i.test(r.SPEC_TEXT) &&
        /-PW$/.test(r.PERMIT_ID)
    : r.PermitTypeClass === layers[i] &&
        !!r.STATUS &&
        !/denied|void|cancel|withdraw|expired/i.test(r.STATUS);
}
function checked(j, i, id, date) {
  const rows = records(j),
    r = rows[0];
  if (
    rows.length !== 1 ||
    !identifier(id) ||
    r.PERMIT_ID !== id ||
    !eligible(r, i) ||
    day(r[field(i)]) !== date ||
    !/^\d{3}[EW]\d{2}[A-D0]{2}\d{5}$/.test(r.TAXLOT)
  )
    throw invalidSourceRecord;
  site(r);
  return r;
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures,
    req = caps[0]?.request;
  const i = layers.findIndex((_, idx) => url(idx) === req?.url);
  if (
    caps.length !== 1 ||
    caps[0].name !== "permit" ||
    req.method !== "GET" ||
    i < 0
  )
    throw invalidSourceRecord;
  const q = req.multiValueQueryString;
  const j = JSON.parse(await readCapture("permit"));
  const first = records(j)[0];
  const date = day(first?.[field(i)]),
    id = first.PERMIT_ID;
  const r = checked(j, i, id, date);
  if (
    Object.keys(q).length !== 4 ||
    Object.entries(query(i, date, date, id)).some(
      ([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]),
    )
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: "rel_" + from + "_" + to });
  await writeJson("source_http_request", req);
  await link(
    "source_http_request_has_source_document",
    "source_http_request",
    input.capture_documents.permit,
  );
  async function emit(type, data) {
    await writeJson(type, data);
    await link(type + "_has_source_http_request", type, "source_http_request");
  }
  const description = i === 4 ? r.SPEC_TEXT : r.DESC || "";
  const kind = [
    "ResidentialConstruction",
    "MobileHomeRV",
    "CommercialConstruction",
    "SiteDevelopment",
    "DrivewayPermit",
  ][i];
  const action = /\b(?:REPL|REPLAC\w*|RPLC)\b/i.test(description)
    ? "Replacement"
    : /\b(?:REPAIR|REP)\b/i.test(description)
      ? "Repair"
      : /\bNEW (?:INSTALL|DWELLING|SFD|HOME|RESIDENCE)\b/i.test(description) &&
          i !== 4
        ? "New"
        : null;
  const status =
    i === 4 || r.StatusClass === "Finaled"
      ? "Completed"
      : /under insp/i.test(r.STATUS)
        ? "InProgress"
        : r.StatusClass === "Issued" || r.StatusClass === "Approved"
          ? "Permitted"
          : null;
  const improvement = {
    permit_number: id,
    improvement_type: kind,
    improvement_action: action,
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  };
  if (i === 4) improvement.permit_close_date = date;
  else {
    improvement.permit_issue_date = date;
    if (/\bFIRE\b/i.test(description)) improvement.is_disaster_recovery = true;
  }
  await emit("property_improvement", improvement);
  await emit("normalized_address", site(r));
  await link(
    "property_improvement_has_address",
    "property_improvement",
    "normalized_address",
  );
  await emit("parcel", { parcel_identifier: r.TAXLOT });
  await link(
    "parcel_has_property_improvement",
    "parcel",
    "property_improvement",
  );
  const file = {
    name:
      "Marion County Public Works " +
      (i === 3 ? "Septic" : layers[i]) +
      " " +
      id,
    original_url: input.captures.sourceUrl.replaceAll("*", "%2A"),
  };
  if (i < 3) file.document_type = "BuildingPermit";
  if (
    /^https:\/\/aca-oregon\.accela\.com\/oregon\/Cap\/CapDetail\.aspx\?Module=(?:Building|Onsite|PublicWorks)&TabName=\w+&capID1=\w+&capID2=\w+&capID3=\w+&agencyCode=MARION_CO&IsToShowInspection=$/.test(
      r.ACA_LINK,
    )
  )
    file.original_url = r.ACA_LINK;
  await emit("file", file);
  await link("property_improvement_has_file", "property_improvement", "file");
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
