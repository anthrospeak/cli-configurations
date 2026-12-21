// Johnson County AIMS Location Services, subject to the KORA no-solicitation
// certification at https://ims.jocogov.org/locationservices/. Public tabs only.
const url = 'https://ims.jocogov.org/locationservices/ajaxreq.aspx';
const tabs = ['summary', 'detail', 'aprdetail'];
function parcel(s) {
  if (
    typeof s !== 'string' ||
    !/^([A-Z]P[A-Z0-9]{8} ?[A-Z0-9]{4,6}|[A-Z]F\d{6}-\d{4}[A-Z]?)$/.test(s)
  )
    throw Error('Invalid Johnson County tax property ID');
  return s.replace(/^([A-Z]P[A-Z0-9]{8}) ?/, '$1 ');
}
function body(id, tab) {
  return (
    (tab === 'summary' ? '' : 'type=' + tab + '&') +
    'id=' +
    encodeURIComponent(id).replace(/%20/g, '+')
  );
}
// These XML datasets have flat Table records. Retain the unmodified XML,
// including empty fields, and reject repeated keys or unexpected containers.
function tables(xml, name) {
  const parts = xml.split('<' + name + '>');
  if (parts.length !== 2 || parts[1].split('</' + name + '>').length !== 2)
    throw Error('Missing or duplicate ' + name);
  const content = parts[1].split('</' + name + '>')[0];
  const rows = [];
  const rest = content.replace(/<Table>([\s\S]*?)<\/Table>/g, (_, text) => {
    const row = Object.create(null);
    const tail = text.replace(
      /<([\w.-]+)(?:\s*\/>|>([^<]*)<\/\1>)/g,
      (_, key, value) => {
        if (Object.hasOwn(row, key)) throw Error('Duplicate AIMS field');
        row[key] = (value ?? '')
          .trim()
          .replace(
            /&(?:apos|amp|gt|lt|quot|#39);/g,
            (x) =>
              ({
                '&apos;': "'",
                '&amp;': '&',
                '&gt;': '>',
                '&lt;': '<',
                '&quot;': '"',
                '&#39;': "'",
              })[x],
          );
        return '';
      },
    );
    if (tail.trim()) throw Error('Unexpected AIMS field structure');
    rows.push(row);
    return '';
  });
  if (rest.trim()) throw Error('Unexpected AIMS table');
  return rows;
}
function single(xml, name) {
  const rows = tables(xml, name);
  if (rows.length !== 1) throw Error('Missing or ambiguous ' + name);
  return rows[0];
}
function records(texts, id) {
  const s = single(texts.summary, 'Propinfo'),
    d = single(texts.detail, 'PropDetail'),
    a = single(texts.aprdetail, 'APRDetail');
  if (
    d.Fips !== '20091' ||
    [s.TaxPropertyID, s.GeoPropertyID, d.GeoPropID, d.TaxPropID, d.PropID].some(
      (v) => v !== id,
    ) ||
    !/^\d{19}$/.test(s.KUPN) ||
    [d.GeoKUPN, d.TaxKUPN, d.KUPN, a.KUPN_format?.replace(/[-.]/g, '')].some(
      (v) => v !== s.KUPN,
    ) ||
    !/^R\d+$/.test(s.QuickRefID) ||
    s.QuickRefID !== d.QuickRefID
  )
    throw Error('Conflicting AIMS parcel or appraisal card');
  if (
    s.AddressCount !== '1' ||
    d.AddPtCount !== '1' ||
    s.PropPolyCount !== '1' ||
    d.NumPolys !== '1' ||
    !s.SitAddline1 ||
    s.SitAddline1 !== d.SALine1 ||
    d.SitAddline1 !== d.SALine1 ||
    !s.SitusCity ||
    !s.SitusZipCode ||
    s.SitusZipCode !== d.SitusZipCode2 ||
    (d.Zip && d.Zip !== s.SitusZipCode) ||
    (d.SitusCityTwp && d.SitusCityTwp !== s.SitusCity)
  )
    throw Error('Missing or conflicting single situs');
  if (
    !/^20\d{2}$/.test(a.TaxYear) ||
    d.YearBuilt !== s.YearBuilt ||
    d.LegalDesc !== s.LegalDesc ||
    [d.TotalValue, s.TotalValue].some(
      (v) => Number(v) !== Number(a.currAprValue2),
    ) ||
    [d.AssTotVal, s.AssessedTotalValue].some(
      (v) => Number(v) !== Number(a.currAssessValue2),
    )
  )
    throw Error('Conflicting assessment evidence');
  return { s, d, a };
}

async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(input ?? {}).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Supply only parcel_id');
  const id = parcel(input.parcel_id);
  const texts = {},
    responses = {};
  for (const tab of tabs) {
    const response = await tools.http.request({
      url,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body(id, tab),
    });
    if (response.status !== 200)
      throw Error('AIMS ' + tab + ' HTTP ' + response.status);
    texts[tab] = response.text();
    if (
      tab === 'summary' &&
      single(texts.summary, 'Propinfo').TaxPropertyID !== id
    )
      throw Error('Unexpected AIMS result');
    responses[tab] = response;
  }
  records(texts, id);
  for (const tab of tabs) await tools.capture.save(tab, responses[tab]);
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
