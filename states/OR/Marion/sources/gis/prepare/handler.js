const valid = (id) => typeof id === "string" && /^[1-9]\d{5}$/.test(id);
const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
function address(row) {
  const csz = /^([A-Z][A-Z '-]*), OR, (97\d{3})(?:-(\d{4}))?$/.exec(
    clean(row.SITUSCSZ),
  );
  const [number, pre, street, type, post, unit] = [
    row.STREETNUM,
    row.PRE_DIR,
    row.STREETNAME,
    row.STREETTYPE,
    row.POST_DIR,
    row.UNITNUM,
  ].map(clean);
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)?$/;
  const line = clean(row.SITUS);
  const base = [number, pre, street, type, post].filter(Boolean).join(" ");
  const extra = line.slice(base.length);
  if (
    !csz ||
    !line.startsWith(base) ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5}/.test(number) ||
    !dir.test(pre) ||
    !dir.test(post) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z]{2,6}$/.test(type) ||
    /\b(?:APT|STE|SUITE|UNIT|SPC|BLDG|BOX|LOT)\b/.test(street)
  )
    throw Error("Missing or conflicting GIS street");
  if (
    unit
      ? !/^[A-Z0-9-]+$/.test(unit) ||
        /^[-0]+$/.test(unit) ||
        ![
          " #",
          " # ",
          " UNIT ",
          " APT ",
          " STE ",
          " SUITE ",
          " SPC ",
          " ",
        ].some((p) => extra === p + unit)
      : !!extra
  )
    throw Error("Conflicting unit");
  if (
    /\b(?:X+|UNKNOWN|UNK|N A|NA|ADDRESS|MISSING|NONE|NO NAME|UNNAMED|NULL|UNAVAILABLE|NO SITE|NO SITUS|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|INVALID|PENDING|WITHHELD|CONFIDENTIAL|REDACTED|TBA|TBD|VARIOUS|MULTIPLE|VACANT|PO BOX)\b/.test(
      (line + " " + csz[1]).replaceAll(".", ""),
    )
  )
    throw Error("Placeholder GIS site");
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: type[0] + type.slice(1).toLowerCase(),
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: csz[1],
    postal_code: csz[2],
    plus_four_postal_code: csz[3] || null,
    route_number: null,
    county_name: "Marion",
    state_code: "OR",
    country_code: "US",
  };
}
const url =
  "https://gis.co.marion.or.us/arcgis/rest/services/Public/Parcels/MapServer/0/query";
function selector(id) {
  if (valid(id)) return "TAXACCT";
  if (typeof id === "string" && /^\d{3}[EW]\d{2}[A-D0]{2}\d{5}$/.test(id))
    return "TAXLOT";
  throw Error("Invalid Marion parcel selector");
}
const query = (id) => ({
  where: [selector(id) + "='" + id + "'"],
  outFields: ["*"],
  returnGeometry: ["false"],
  f: ["json"],
});
function select(data, id) {
  const row = data.features?.[0]?.attributes;
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    row?.[selector(id)] !== id ||
    !valid(row.TAXACCT) ||
    !clean(row.TAXLOT)
  )
    throw Error("Expected one matching Marion parcel");
  return { row, site: address(row) };
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== "parcel_id"
  )
    throw Error(
      "Only a Marion tax account or tax lot parcel_id string is accepted",
    );
  const id = input.parcel_id;
  selector(id);
  if (Object.keys(params || {}).length) throw Error("Unexpected parameters");
  const r = await tools.http.request({
    method: "GET",
    url,
    multiValueQueryString: query(id),
  });
  if (r.status !== 200) throw Error("Marion GIS HTTP " + r.status);
  select(r.json(), id);
  await tools.capture.save("parcel", r);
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
