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
    throw Error("Invalid permit timestamp");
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
    throw Error("Invalid or truncated permit response. Use a shorter range.");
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
    throw Error("Missing or ambiguous permit site");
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
    throw Error("Missing or conflicting permit, date, class or tax lot");
  site(r);
  return r;
}
async function get(tools, i, from, to, id) {
  const reply = await tools.http.request({
    method: "GET",
    url: url(i),
    multiValueQueryString: query(i, from, to, id),
  });
  if (reply.status !== 200) throw Error("Marion permit HTTP " + reply.status);
  return reply;
}
export async function list({ tools, from, to, params }) {
  if (
    Object.keys(params || {}).length ||
    !valid(from) ||
    !valid(to) ||
    to < from
  )
    throw Error("Only from and to dates are accepted");
  const rows = [],
    seen = new Set();
  for (let i = 0; i < layers.length; i++) {
    const reply = await get(tools, i, from, to);
    for (const r of records(reply.json())) {
      const date = day(r[field(i)]);
      if (date < from || date > to) throw Error("Permit outside date range");
      if (!eligible(r, i)) continue;
      if (!identifier(r.PERMIT_ID) || seen.has(r.PERMIT_ID))
        throw Error("Ambiguous permit ID");
      seen.add(r.PERMIT_ID);
      rows.push({ request_identifier: r.PERMIT_ID, date, category: layers[i] });
    }
  }
  return { rows };
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== "category,date,request_identifier" ||
    Object.keys(params || {}).length ||
    !valid(input.date) ||
    !identifier(input.request_identifier) ||
    !layers.includes(input.category)
  )
    throw Error("Expected unchanged Marion permit list row");
  const i = layers.indexOf(input.category),
    id = input.request_identifier;
  const reply = await get(tools, i, input.date, input.date, id);
  checked(reply.json(), i, id, input.date);
  await tools.capture.save("permit", reply);
}
