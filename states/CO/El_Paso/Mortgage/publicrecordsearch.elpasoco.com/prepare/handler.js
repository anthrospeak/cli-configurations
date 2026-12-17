const base = 'https://publicrecordsearch.elpasoco.com/';
const entry = base + 'RealEstate/SearchEntry.aspx';
const results = base + 'RealEstate/SearchResults.aspx';

async function get(tools, url) {
  const response = await tools.http.get(url);
  if (response.status !== 200) throw Error('Recorder GET HTTP ' + response.status);
  return response;
}

async function post(tools, url, $, target, fields) {
  const form = { __EVENTTARGET: target, __EVENTARGUMENT: '' };
  $('input[type="hidden"][name]').each((_, field) => {
    form[$(field).attr('name')] = $(field).attr('value') || '';
  });
  Object.assign(form, fields);
  const body = Object.entries(form)
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
    .join('&');
  return tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
}

// Infragistics serializes the editor's submitted value in its hidden client state.
function editor(value) {
  const state = '01' + value;
  return '|0|' + state + '||' + JSON.stringify([[[[], {}], [], []], [[], []], state]);
}

async function search(tools, filters) {
  const home = tools.cheerio.load((await get(tools, base)).text());
  if (!home('#cph1_lnkAccept').length) throw Error('Recorder disclaimer page changed');
  const welcome = await post(tools, base, home, 'ctl00$cph1$lnkAccept', {});
  if (!(welcome.status === 302 && welcome.headers.location === '/'))
    throw Error('Recorder index unavailable');
  const form = tools.cheerio.load((await get(tools, entry)).text());
  const type = form('input[value="TD"]').attr('name');
  if (!type) throw Error('Deed of trust filter unavailable');
  const button = 'ctl00$cphNoMargin$SearchButtons1$btnSearch';
  const response = await post(tools, entry, form, button, {
    [button]: 'Search',
    [type]: 'TD',
    ...filters,
  });
  if (response.status !== 302 || response.headers.location !== '/RealEstate/SearchResults.aspx') {
    throw Error('No recorder results or unexpected search response HTTP ' + response.status);
  }
  return get(tools, results);
}

// Resolve columns by the recorder grid's field keys instead of display order.
function records($) {
  const fields = [];
  $('th[data-ig]').each((_, th) => {
    const m = $(th)
      .attr('data-ig')
      .match(/:idx:(\d+):key:([^:]+):/);
    if (m) fields[Number(m[1])] = m[2];
  });
  const docs = new Map();
  $('tbody[data-ig$=":mkr:rows"] > tr').each((_, row) => {
    const values = {};
    $(row)
      .children('td')
      .each((i, cell) => {
        values[fields[i]] = $(cell).text().trim();
      });
    if (values.DOCUMENT_TYPE_DESC !== 'DEED OF TRUST') throw Error('Unexpected recorder document type');
    const id = values.INSTRUMENT_NUMBER;
    const date = values.DATE_RECEIVED?.match(/^(\d\d)\/(\d\d)\/(\d{4})$/);
    if (!/^\d{9}$/.test(id) || !date) throw Error('Missing recording number or date');
    const iso = date[3] + '-' + date[1] + '-' + date[2];
    if (docs.has(id) && docs.get(id) !== iso) throw Error('Conflicting recording dates');
    docs.set(id, iso);
  });
  if (!docs.size) throw Error('No deed of trust in recorder grid');
  return docs;
}

export async function list({ from, to, tools }) {
  const date = (day) => editor(day.split('-').map(Number).join('-') + '-0-0-0-0');
  let response = await search(tools, {
    cphNoMargin_f_ddcDateFiledFrom_clientState: date(from),
    cphNoMargin_f_ddcDateFiledTo_clientState: date(to),
  });
  const docs = new Map();
  let total,
    end = 0,
    page = 1;
  do {
    const $ = tools.cheerio.load(response.text());
    const count = (name) =>
      Number(
        $('#cphNoMargin_cphNoMargin_SearchCriteriaTop_' + name)
          .text()
          .trim(),
      );
    total = count('TotalRows');
    const start = count('StartRow');
    if (start !== end + 1 || !(count('EndRow') >= start && count('EndRow') <= total)) {
      throw Error('Inconsistent recorder pagination');
    }
    end = count('EndRow');
    for (const [id, recorded] of records($)) {
      if (recorded < from || recorded > to) throw Error('Recording outside requested dates');
      docs.set(id, recorded);
    }
    if (end < total) response = await get(tools, results + '?pg=' + ++page);
  } while (end < total);
  const rows = Array.from(docs, ([request_identifier, recording_date]) => ({
    request_identifier,
    recording_date,
  }));
  // The public index can stop counting at 300 party rows.
  const truncated = total >= 300;
  return {
    rows,
    portal_total: total,
    listed_count: rows.length,
    truncated,
    gaps: truncated ? ['Possible recorder result cap. Narrow the date range.'] : [],
  };
}

export async function fetch({ input, tools }) {
  const id = input.instrument_number ?? input.request_identifier;
  if (
    typeof id !== 'string' ||
    !/^\d{9}$/.test(id) ||
    input.parcel_id ||
    input.parcel ||
    (input.request_identifier && input.request_identifier !== id)
  )
    throw Error('Expected one standalone recorder instrument');
  const response = await search(tools, {
    cphNoMargin_f_txtInstrumentNoFrom: id,
    cphNoMargin_f_txtInstrumentNoTo: id,
    cphNoMargin_f_txtInstrumentNoFrom_clientState: editor(id),
    cphNoMargin_f_txtInstrumentNoTo_clientState: editor(id),
  });
  const docs = records(tools.cheerio.load(response.text()));
  if (
    docs.size !== 1 ||
    !docs.has(id) ||
    (input.recording_date && input.recording_date !== docs.get(id))
  ) {
    throw Error('Recorder instrument mismatch');
  }
  await tools.capture.save('instrument', response);
}
