// Use a supplied manifest of EDGAR exhibits, each paired with the Orange
// County instrument it discloses. Filing dates are not recording dates.
function record(row) {
  const id = row.instrument_number ?? row.request_identifier;
  if (
    typeof id !== 'string' ||
    !/^\d{11}$/.test(id) ||
    !/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d{18}\/[\w.-]+\.html?$/i.test(row.url)
  )
    throw Error('Expected an Orange instrument number and an SEC EDGAR HTML exhibit URL');
  return { request_identifier: id, url: row.url };
}

export function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Provide params.rows of instrument_number and url');
  return params.rows.map(record);
}

export async function fetch({ input, params, tools }) {
  const { request_identifier: id, url } = record(input);
  // External operators should set params.user_agent to their own SEC contact.
  const response = await tools.http.request({
    url,
    method: 'GET',
    headers: {
      'User-Agent': params.user_agent || 'Elephant XYZ Property Research contact@elephant.xyz',
    },
  });
  if (response.status !== 200) throw Error('SEC exhibit HTTP ' + response.status);
  const text = tools.cheerio.load(response.text())('body').text().replace(/\s+/g, ' ');
  const debt = text.match(
    /Existing Financing\s*["”] shall mean the loan in the original principal amount of \$([\d,]+(?:\.\d+)?) secured by [^.]{0,120}Mortgage,[^.]{0,300}in favor of the Existing Lender and recorded in the Official Records of Orange County, Florida as Instrument No\. (\d{11})\b/i,
  );
  if (debt?.[2] !== id) throw Error('Requested recording not found in this exhibit');
  await tools.capture.save('exhibit-' + id, response);
}
