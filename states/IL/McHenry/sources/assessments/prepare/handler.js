const isPin = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);

function selector(input, params) {
  const keys = Object.keys(input ?? {});
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !isPin(id)
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  return id;
}

const origin = 'https://co-mchenry-il.smartgovcommunity.com';
const parcelPath =
  /^\/Parcels\/ParcelDetail\/Index\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;
function parcelId($, path) {
  const key = parcelPath.exec(path)?.[1];
  const title = $('.min-template-content-title');
  if (
    !key ||
    $('input#Id').length !== 1 ||
    $('input#Id').attr('value') !== key ||
    title.length !== 1
  )
    return null;
  return /^Parcel Detail:\s*(\d{2}-\d{2}-\d{3}-\d{3})(?:\s|$)/.exec(
    title.text().trim(),
  )?.[1];
}

export async function fetch({ input, params, tools }) {
  const pin = selector(input, params);
  if (input.request_identifier !== pin)
    throw Error('REQUEST_IDENTIFIER_REQUIRED');
  const res = await tools.http.request({
    url: origin + '/Parcels/ParcelHome/ParcelSelected',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'parcelSearch=' + pin,
  });
  const path = (res.headers.location ?? '').split('?')[0];
  if (res.status !== 302 || !parcelPath.test(path))
    throw Error('MISSING_PARCEL');
  const detail = await tools.http.get(origin + path);
  if (
    detail.status !== 200 ||
    parcelId(tools.cheerio.load(detail.text()), path) !== pin
  )
    throw Error('PARCEL_MISMATCH');
  await tools.capture.save('assessment', detail);
}
