const base = "https://walkerproperty.assurancegov.com/Property/";
const form =
  "PropertySearchYear=0&PropertySearchType=parcel&SearchCriteria.Criteria1=";
const valid = (id) =>
  typeof id === "string" &&
  /^(?![0 ]+$)\d{4}[a-zA-Z0-9]? {0,5}\d{3}(?:[a-zA-Z0-9]{1,5})?$/.test(id);
const compact = (s) => (typeof s === "string" ? s.replace(/ +/g, "") : "");
const text = (v) =>
  String(v ?? "")
    .trim()
    .replace(/\s+/g, " ");
const upper = (v) => text(v).toUpperCase();
const session =
  /__RequestVerificationToken|sessionid|access_token|__VIEWSTATE|name=["']password/i;
function line(value) {
  // The annual register alternates between long and short suffixes.
  const suffixes = {
    STREET: "ST",
    ROAD: "RD",
    TRAIL: "TRL",
    DRIVE: "DR",
    LANE: "LN",
    COURT: "CT",
    CIRCLE: "CIR",
    PLACE: "PL",
    AVENUE: "AVE",
    BOULEVARD: "BLVD",
    PARKWAY: "PKWY",
    COVE: "CV",
  };
  return upper(value).replace(
    /\b[A-Z]+(?=(?: [1-9]\d*[A-Z]?)?$)/,
    (end) => suffixes[end] || end,
  );
}
function address(value) {
  const words = line(value).split(" "),
    number = words.shift();
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffixes =
    "St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn".split(
      " ",
    );
  const unit =
    /^(?:UNIT|APT|STE|SUITE)$/.test(words.at(-2)) &&
    /^[A-Z0-9][A-Z0-9-]*$/.test(words.at(-1))
      ? words.splice(-2)[1]
      : /^#[A-Z0-9][A-Z0-9-]*$/.test(words.at(-1))
        ? words.pop().slice(1)
        : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const type = suffixes.find((s) => upper(s) === words.at(-1));
  if (type) words.pop();
  const name = words.join(" ");
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !type ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(UNIT|BLDG|STE|APT|SUITE|UNKNOWN|UNK|UNASSIGNED|TBD|TBA|MISSING|UNNAMED|NA|NOT ASSIGNED|NO NAME|ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX|P O BOX|NONAME|REDACTED|NOT PROVIDED|NO STREET|TEST|VARIOUS|PENDING|NOT AVAILABLE|NO SITE|UNADDRESSED|UNLOCATED|PARCEL|N A|X+)\b/.test(
      name,
    ) ||
    (unit && /^(?:0+|NONE|NA|UNKNOWN|TBD|NULL|UNK|X+)$/.test(unit))
  )
    throw Error("Missing or ambiguous Walker tax address");
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    state_code: "GA",
    country_code: "US",
    postal_code: null,
    plus_four_postal_code: null,
    county_name: "Walker",
  };
}
// Quote bare ID tokens before parsing. Skip whole strings so embedded text
// cannot masquerade as a key, and leave the original capture untouched.
function preserveIds(raw) {
  return raw.replace(
    /("(?:ParcelID|ParcelInfoID)"\s*:\s*)([1-9]\d*)(?=\s*[,}])|"(?:[^"\\]|\\.)*"/g,
    (token, key, digits) => (key ? key + '"' + digits + '"' : token),
  );
}
const positiveId = (id) => typeof id === "string" && /^0*[1-9]\d*$/.test(id);

function search(html, id) {
  const m = /"data":\{"Data":(\[.*?\]),"Total":(\d+)/.exec(html);
  if (!valid(id) || !m || session.test(html))
    throw Error("Missing public Walker search");
  const all = JSON.parse(preserveIds(m[1]));
  if (
    !Array.isArray(all) ||
    !all.length ||
    all.length !== Number(m[2]) ||
    all.some(
      (r) =>
        !r ||
        compact(r.ParcelNumber) !== compact(id) ||
        (id.includes(" ") && id !== r.ParcelNumber) ||
        r.ParcelNumberFormatted !== r.ParcelNumber,
    )
  )
    throw Error("Ambiguous tax search");
  // A mobile home can be taxed under its own distinct account at the land PIN.
  const records = all
    .filter((r) => r.PropertyType === "Real")
    .sort((a, b) => b.tyYEAR - a.tyYEAR);
  for (const record of records) {
    if (typeof record.Account === "string")
      record.Account = record.Account.trim();
  }
  const current = records[0],
    statement = records.find((r) => r.BalanceDue === 0);
  if (
    !current ||
    !statement ||
    !positiveId(current.ParcelID) ||
    !positiveId(statement.ParcelInfoID) ||
    typeof statement.Account !== "string" ||
    !/^(?:[A-Z0-9]+|\d{4}-\d+-PCL)$/.test(statement.Account) ||
    new Set(records.map((r) => r.tyYEAR)).size !== records.length ||
    new Set(records.map((r) => r.ParcelInfoID)).size !== records.length
  )
    throw Error("Missing settled real property summary or duplicate year");
  const site = address(current.PhysAddress);
  const street = line(current.PhysAddress);
  for (const r of records) {
    const prior = line(r.PhysAddress);
    if (
      r.TaxType !== "REAL" ||
      r.ParcelID !== current.ParcelID ||
      r.ParcelNumber !== current.ParcelNumber ||
      !valid(r.ParcelNumber) ||
      !Number.isFinite(r.BalanceDue) ||
      !Number.isInteger(r.tyYEAR) ||
      r.tyYEAR < 1900 ||
      r.tyYEAR > 2026 ||
      r.tyYEAR !== r.tyYEAR_BILLING ||
      !Number.isFinite(r.TotalTax) ||
      r.TotalTax < 0 ||
      typeof r.BillNum !== "string" ||
      !/^[A-Z0-9-]+$/.test(r.BillNum) ||
      typeof r.PhysAddress !== "string" ||
      !positiveId(r.ParcelInfoID) ||
      (prior && prior !== street && prior !== street.replace(/^\d+[A-Z]? /, ''))
    )
      throw Error("Conflicting tax record " + r.tyYEAR);
  }
  return { current, records, statement, site };
}
// The same ParcelID and PIN carry through legacy bills with blank locations.
// Their charge breakdowns distinguish taxes from fees included in TotalTax.
function documents({ records, current, statement }) {
  if (line(statement.PhysAddress) !== line(current.PhysAddress))
    throw Error("Inconsistent settled site");
  const bills = records.filter((r) => r.BalanceDue === 0);
  return [
    ["summary", "Summary", statement],
    ...bills.map((r) => [
      r === statement ? "taxbill" : "bill-" + r.tyYEAR,
      "TaxBill",
      r,
    ]),
  ];
}
// Assurance's Summary uses the account as printed. Its TaxBill href
// removes leading zero padding from the account parameter only.
function accountFor(r, page) {
  const account = r.Account.trim();
  return page === "TaxBill" ? account.replace(/^0+(?=[A-Z0-9])/, "") : account;
}
function queryFor(r, page) {
  if (
    !positiveId(r.ParcelInfoID) ||
    typeof r.Account !== "string" ||
    !/^(?:[A-Z0-9]+|\d{4}-\d+-PCL)$/.test(r.Account)
  )
    throw Error("Invalid public tax link");
  return "?pcliID=" + r.ParcelInfoID + "&pan=" + accountFor(r, page);
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.parcel_id ?? input?.request_identifier;
  if (
    !valid(id) ||
    keys.length !== 1 ||
    keys.some(
      (k) =>
        !["parcel_id", "request_identifier"].includes(k) || input[k] !== id,
    ) ||
    Object.keys(params ?? {}).length
  )
    throw Error("Expected one Walker parcel identifier as a string");
  const response = await tools.http.request({
    url: base + "Search",
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form + compact(id),
  });
  if (response.status !== 200)
    throw Error("Tax search HTTP " + response.status);
  const data = search(response.text(), id);
  await tools.capture.save("history", response);
  // Payment forms on open bills contain session-specific state.
  for (const [name, page, r] of documents(data)) {
    await new Promise((resolve) => setTimeout(resolve, 1300));
    const detail = await tools.http.get(base + page + queryFor(r, page));
    if (
      detail.status !== 200 ||
      session.test(detail.text()) ||
      (!detail.text().includes(r.ParcelNumber) &&
        !(
          name.startsWith("bill-") &&
          detail.text().includes("Tax Bill does not exist for this parcel.") &&
          !detail.text().includes("Map/Parcel:")
        )) ||
      !detail.text().includes("Walker County, Georgia")
    )
      throw Error("Unavailable or session-bearing Walker " + name);
    await tools.capture.save(name, detail);
  }
}
