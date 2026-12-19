// Clackamas County GIS, CMap taxlots (ArcGIS item ba94373905a54b82b05946e164e38ec9).
const url =
  "https://services3.arcgis.com/I2eWXOndpF9m8oKC/arcgis/rest/services/Taxlots_CMap/FeatureServer/0/query";
const valid = (id) => typeof id === "string" && /^(?!00000000)\d{8}$/.test(id);
const clean = (s) => s.replace(/\s+/g, " ").trim();
const query = (id) => ({
  where: ["PARCEL_NUMBER='" + id + "'"],
  outFields: ["*"],
  returnGeometry: ["false"],
  f: ["json"],
});
function select(data, id) {
  const a = data.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.PARCEL_NUMBER !== id
  )
    throw Error("Expected one matching Clackamas parcel");
  if (
    !a.SITUS ||
    !a.SITUS_CITY ||
    !/^97\d{3}$/.test(a.SITUS_ZIP) ||
    clean(a.SITUS_FULL || "") !==
      clean([a.SITUS, a.SITUS_CITY, a.SITUS_ZIP].join(", "))
  )
    throw Error("Missing or conflicting property address");
  return a;
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== "parcel_id" ||
    !valid(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error("Provide only an eight-digit parcel_id string");
  const id = input.parcel_id;
  const reply = await tools.http.request({
    url,
    method: "GET",
    multiValueQueryString: query(id),
  });
  if (reply.status !== 200) throw Error("CMap HTTP " + reply.status);
  select(reply.json(), id);
  await tools.capture.save("taxlot", reply);
}
