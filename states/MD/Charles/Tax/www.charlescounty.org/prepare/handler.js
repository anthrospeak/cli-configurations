const base = 'https://www.charlescounty.org/treas/taxes/acctinquiry/'
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^09\d{8}$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Charles ten-digit parcel_id string')
  const local = input.parcel_id.slice(2)
  const account = await tools.http.request({
    method: 'GET',
    url: base + 'display.jsp',
    multiValueQueryString: { txtPropertyNumber: [local] },
  })
  const $ = tools.cheerio.load(account.text())
  if (
    account.status !== 200 ||
    $('td')
      .filter((_, e) => $(e).text().trim() === 'Property Number:')
      .next()
      .text()
      .trim() !== local ||
    !account.text().includes('legal.jsp?propertyNumber=' + local + "'")
  )
    throw Error('Account mismatch')
  const legal = await tools.http.request({
    method: 'GET',
    url: base + 'legal.jsp',
    multiValueQueryString: { propertyNumber: [local] },
  })
  if (legal.status !== 200 || !legal.text().includes('PARCEL'))
    throw Error('Missing legal description')
  for (const response of [account, legal]) {
    if (/sessionid|csrf|set-cookie|password|auth_token/i.test(response.text()))
      throw Error('Stateful response cannot be captured')
  }
  await tools.capture.save('account', account)
  await tools.capture.save('legal', legal)
}
