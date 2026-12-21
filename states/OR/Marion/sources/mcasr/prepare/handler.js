const valid = (id) => typeof id === "string" && /^[1-9]\d{5}$/.test(id);
const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
function address(raw) {
  const s = clean(raw).toUpperCase();
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(NE|NW|SE|SW|N|E|S|W) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|SQ|ALY|PASS|RDG|VW|GLN|PARK|PT|CV|BND|HTS|RUN)(?: (NE|NW|SE|SW|N|E|S|W))?(?: (?:# ?|UNIT |STE |SUITE |APT |SPC )([A-Z0-9-]+))? ([A-Z][A-Z '-]*) OR (97\d{3})(?:-(\d{4}))?$/.exec(
      s,
    );
  const invalid =
    /\b(?:X+|UNKNOWN|UNK|N A|NA|ADDRESS|MISSING|NONE|NO NAME|UNNAMED|NULL|UNAVAILABLE|NO SITE|NO SITUS|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|INVALID|PENDING|WITHHELD|CONFIDENTIAL|REDACTED|TBA|TBD|VARIOUS|MULTIPLE|VACANT|PO BOX)\b/;
  if (
    !m ||
    /^9{5}/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /^[-0]+$/.test(m[6]) ||
    invalid.test(s.replaceAll(".", "")) ||
    /\b(?:N|S|E|W|SW|SE|NW|NE|APT|UNIT|STE|SUITE|SPC|BLDG|LOT|BOX)\b/.test(
      m[3] + " " + m[7],
    )
  )
    throw Error("Ambiguous or missing Marion situs");
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    route_number: null,
    state_code: "OR",
    country_code: "US",
    county_name: "Marion",
  };
}
const base = "https://mcasr.co.marion.or.us/";
function field($, name) {
  const node = $('[id="ContentPlaceHolder1_' + name + '"]');
  if (node.length !== 1) throw Error("Missing or repeated " + name);
  return clean(node.text());
}
function identify($, id) {
  if (
    !valid(id) ||
    field($, "lblAccountID") !== id ||
    field($, "lblTaxAccountID") !== id ||
    field($, "lblTaxRollTypeFull") !== "Real Property" ||
    !field($, "lblTaxlotNumber")
  )
    throw Error("Wrong account or roll");
  for (const name of ["LandTaxAccountID", "ImprovementsTaxAccountID"]) {
    if ($("#ContentPlaceHolder1_" + name).length && field($, name) !== id)
      throw Error("Conflicting account details");
  }
  const situs = $("#ContentPlaceHolder1_lblSitusAddress");
  if (
    clean(situs.parent().prev().text()) !== "Primary Situs Address:" ||
    situs.children().length
  )
    throw Error("Unexpected situs field");
  return address(field($, "lblSitusAddress"));
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== "parcel_id" ||
    !valid(input.parcel_id)
  )
    throw Error("Only a six-digit Marion parcel_id string is accepted");
  const id = input.parcel_id;
  if (Object.keys(params || {}).length) throw Error("Unexpected parameters");
  // Invoking this handler accepts the public Marion County Assessor and Internet Mapper disclaimer at Default.aspx.
  const query = { pid: [id] };
  const start = await tools.http.request({
    method: "GET",
    url: base + "Default.aspx",
    multiValueQueryString: query,
  });
  if (start.status !== 200) throw Error("Disclaimer HTTP " + start.status);
  const $ = tools.cheerio.load(start.text()),
    form = {};
  $('form#form1 input[type="hidden"][name], #ContentPlaceHolder1_Accept').each(
    (_, el) => {
      form[$(el).attr("name")] = $(el).val() || "";
    },
  );
  if (
    !form.__VIEWSTATE ||
    !form.__EVENTVALIDATION ||
    form["ctl00$ContentPlaceHolder1$Accept"] !== "Accept" ||
    !$("body").text().includes("Marion County Internet Mapper")
  )
    throw Error("Unexpected Marion disclaimer");
  const accepted = await tools.http.request({
    method: "POST",
    url: base + "Default.aspx",
    multiValueQueryString: query,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v))
      .join("&"),
  });
  if (
    accepted.status !== 302 ||
    accepted.headers.location !== "/PropertySummary.aspx?pid=" + id
  )
    throw Error("Unexpected disclaimer redirect HTTP " + accepted.status);
  const reply = await tools.http.request({
    method: "GET",
    url: base + "PropertySummary.aspx",
    multiValueQueryString: query,
  });
  if (reply.status !== 200)
    throw Error("Property Summary HTTP " + reply.status);
  identify(tools.cheerio.load(reply.text()), id);
  await tools.capture.save("summary", reply);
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
