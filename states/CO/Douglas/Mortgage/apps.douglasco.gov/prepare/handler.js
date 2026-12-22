import { createHash } from "node:crypto";
// Douglas County, CO Clerk and Recorder LandmarkWeb. Draft, untested: the site shows a
// click-through disclaimer that needs operator approval before any search runs.
const base = "https://apps.douglasco.gov/LandmarkWeb/";
// Not checked live (it sits behind the disclaimer): the Landmark doc-type label for an
// original deed of trust in Douglas. Confirm it on approved test runs.
const KIND = "DEED OF TRUST";
const NOTICE_SHA256 =
  "fb06ad270f24f803e247b8211758fe82ffcfb93d4069c7270fd1e6c043ff2a46";
const dateOk = (d) =>
  typeof d === "string" &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
const iso = (d) => d.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, "$3-$1-$2");
function record(text, load) {
  const $ = load(text);
  function values(label) {
    const t = $("td.boldTD").filter((_, el) => $(el).text().trim() === label);
    if (t.length > 1) throw Error("Conflicting Recorder detail for " + label);
    return (t.next("td").html() || "")
      .split(/<br\s*\/?>/i)
      .map((s) => $("<div>").html(s).text().replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }
  function one(label) {
    const parts = values(label);
    if (parts.length > 1) throw Error("Ambiguous " + label);
    return parts[0] || "";
  }
  const ids = [...text.matchAll(/var docId = '(\d+)'/g)];
  const labels = ["Reception #", "Instrument #"].filter((l) => one(l));
  const instrument = labels.length === 1 ? one(labels[0]) : "",
    date = iso(one("Record Date").split(" ")[0]),
    kind = one("Doc Type"),
    count = Number(one("# of Pages"));
  if (
    ids.length !== 1 ||
    !/^\d+$/.test(instrument) ||
    !dateOk(date) ||
    kind !== KIND ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 1000
  )
    throw Error("Invalid Douglas deed of trust detail");
  return { id: ids[0][1], instrument, date, kind, count, values, one };
}
const pause = () => new Promise((r) => setTimeout(r, 2000));
async function request(tools, path, fields) {
  // At least 2 seconds between requests to the Recorder.
  await pause();
  const res = await tools.http.request({
    url: base + path,
    ...(fields
      ? {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "x-requested-with": "XMLHttpRequest",
          },
          body: Object.entries(fields)
            .map(([k, v]) => k + "=" + encodeURIComponent(v))
            .join("&"),
        }
      : {}),
  });
  if (
    path === "Document/Index" &&
    res.status === 302 &&
    res.headers.location === "/LandmarkWeb/Search/Index"
  )
    return request(tools, "Search/Index");
  if (res.status !== 200)
    throw Error("Recorder HTTP " + res.status + " " + path.split("?")[0]);
  if (
    res.type !== "image/png" &&
    /invalid captcha|data-sitekey|recaptcha|verify you are human|access denied|session expired|login required|log on to view|purchase required|add to cart/i.test(
      res.text(),
    )
  )
    throw Error("Recorder requires operator review");
  return res;
}
async function open(params, tools) {
  // Consent only: never data selection.
  if (params?.disclaimerApproved !== true || Object.keys(params).length !== 1)
    throw Error("Douglas Recorder requires disclaimerApproved only");
  const home = (await request(tools, "")).text();
  const notice = home
    .split("<h3>Disclaimer</h3>")[1]
    ?.split('<div class="modal-footer"')[0]
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (
    !notice ||
    createHash("sha256").update(notice).digest("hex") !== NOTICE_SHA256 ||
    !home.includes('onclick="SetDisclaimer();"')
  )
    throw Error("Review changed Recorder disclaimer");
  await request(tools, "Search/SetDisclaimer", {});
}
export async function list({ from, to, params, tools }) {
  if (!dateOk(from) || !dateOk(to) || from > to)
    throw Error("Invalid recording dates");
  await open(params, tools);
  await request(
    tools,
    "search/index?theme=.blue&section=searchCriteriaRecordDate&quickSearchSelection=",
  );
  const rows = [],
    seen = new Set();
  const cell = (v) =>
    String(v ?? "")
      .replace(/^(nobreak_|hidden_)/, "")
      .trim();
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10),
      day = date.slice(5, 7) + "/" + date.slice(8) + "/" + date.slice(0, 4);
    const search = await request(tools, "Search/RecordDateSearch", {
      beginDate: day,
      endDate: day,
      recordCount: "2000",
      exclude: "false",
      ReturnIndexGroups: "false",
      townName: "",
      mobileHomesOnly: "false",
    });
    if (!search.text().includes("GetSearchResults"))
      throw Error("Unexpected Recorder search result");
    const result = (
      await request(tools, "Search/GetSearchResults", {
        draw: 1,
        start: 0,
        length: -1,
      })
    ).json();
    if (
      !Array.isArray(result.data) ||
      result.data.length !== result.recordsTotal ||
      result.recordsFiltered !== result.recordsTotal ||
      result.recordsTotal >= 2000
    )
      throw Error("Incomplete daily recording results");
    for (const r of result.data) {
      // Column order is county-configured in Landmark and was not observed for Douglas,
      // so match cells by value and let fetch verify every field on the detail page.
      const cells = Object.values(r).map(cell);
      if (!cells.includes(KIND)) continue;
      const id = /^doc_(\d+)_\d+$/.exec(r.DT_RowId)?.[1];
      if (!id || seen.has(id)) throw Error("Conflicting deed of trust index");
      // New recordings may carry a status cell (for example "Not Verified"); the date
      // must still match the searched day.
      if (!cells.includes(day)) throw Error("Conflicting recorder date");
      seen.add(id);
      rows.push({ id, date, kind: KIND });
    }
  }
  return { rows, portal_total: rows.length, listed_count: rows.length };
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== "date,id,kind" ||
    !dateOk(input.date) ||
    typeof input.id !== "string" ||
    !/^\d+$/.test(input.id) ||
    input.kind !== KIND
  )
    throw Error("Expected unchanged deed of trust list row");
  await open(params, tools);
  await request(
    tools,
    "search/index?theme=.blue&section=searchCriteriaRecordDate&quickSearchSelection=",
  );
  await request(tools, "Document/Index", {
    id: input.id,
    row: "1",
    navigationType: "",
  });
  const response = await request(tools, "Document/GetDocumentInformation", {
    id: input.id,
  });
  const text = response.text();
  if (
    /(?:[a-zA-Z0-9+/]{100,}|sessionid|access_token|password|PrintDoc\()/i.test(
      text,
    )
  )
    throw Error("Unexpected session material in Recorder detail");
  const d = record(text, tools.cheerio.load);
  if (d.id !== input.id || d.date !== input.date || d.kind !== input.kind)
    throw Error("Recorder detail differs from list row");
  await tools.capture.save("record", response);
  for (let p = 1; p <= Math.min(4, d.count); p++) {
    const image = await request(
      tools,
      "Document/GetDocumentImage/?documentId=" +
        d.id +
        "&index=0&pageNum=" +
        p +
        "&type=normal&rotate=0",
    );
    if (
      image.type !== "image/png" ||
      image.body.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      image.body.subarray(-12).toString("hex") !== "0000000049454e44ae426082"
    )
      throw Error("Missing or truncated Recorder scan");
    await tools.capture.save("page-" + p, image);
  }
}
