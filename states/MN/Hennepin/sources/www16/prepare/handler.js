const url = 'https://www16.co.hennepin.mn.us/pins/pidresult.jsp';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function page($, pid, year) {
  const rows = new Map();
  $('.row').each((_, el) => {
    const cols = $(el).children('.col');
    if (cols.length < 2) return;
    const label = clean(cols.first().text());
    if (!label.endsWith(':')) return;
    if (rows.has(label)) throw Error('Duplicate field ' + label);
    rows.set(
      label,
      cols
        .slice(1)
        .toArray()
        .map((c) => clean($(c).clone().find('a').remove().end().text())),
    );
  });
  function get(label) {
    const row = rows.get(label + ':');
    if (!row) throw Error('Missing PINS field ' + label);
    return row[0];
  }
  const years = $('select#year option')
    .toArray()
    .map((el) => clean($(el).text()));
  const selected = clean($('select#year option[selected]').text());
  if (
    !/^\d{13}$/.test(pid) ||
    /^0+$/.test(pid) ||
    get('Property ID number') !== pid.replace(/^(..)(...)(..)(..)(....)$/, '$1-$2-$3-$4-$5') ||
    !years.length ||
    years.some((y) => !/^20\d\d$/.test(y)) ||
    new Set(years).size !== years.length ||
    selected !== (year || years[0]) ||
    !years.includes(selected) ||
    clean($('h3.card-title').text()) !== 'Parcel data for taxes payable ' + selected ||
    !get('Address') ||
    !get('Municipality')
  )
    throw Error('Missing or conflicting Hennepin property or tax year');
  return { rows, get, years, selected };
}
async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?!0{13})\d{13}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Only a 13-digit Hennepin parcel_id string is accepted');
  const pid = input.parcel_id;
  async function request(year) {
    const multiValueQueryString = { pid: [pid] };
    if (year) multiValueQueryString.year = [year];
    const r = await tools.http.request({ url, method: 'GET', multiValueQueryString });
    if (r.status !== 200) throw Error('Hennepin PINS HTTP ' + r.status);
    const detail = page(tools.cheerio.load(r.text()), pid, year);
    await tools.capture.save('roll' + detail.selected, r);
    return detail;
  }
  const current = await request();
  for (const year of current.years.slice(1)) await request(year);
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
