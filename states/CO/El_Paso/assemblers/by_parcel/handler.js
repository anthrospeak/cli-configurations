// Source keys are opaque. Match the exact schedule strings in the original
// requests and check the assessor card before forwarding either capture.
function index(inputs, name, base) {
  const byId = new Map();
  for (const input of inputs) {
    const [capture] = input.captures;
    const request = capture?.request;
    if (input.captures.length !== 1 || capture.name !== name || request?.method !== 'GET' ||
        !request.url.startsWith(base))
      throw Error('Unexpected El Paso source request');
    const id = request.url.slice(base.length);
    if (!/^\d{10}$/.test(id) ||
        (input.request_identifier != null && input.request_identifier !== id) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id))
      throw Error('Inconsistent El Paso schedule');
    if (byId.has(id)) throw Error('Duplicate El Paso schedule');
    byId.set(id, capture);
  }
  return byId;
}

export async function assemble({ sources, tools, emit }) {
  const cards = index(sources.assessor, 'card', 'https://property.spatialest.com/co/elpaso/api/v1/recordcard/');
  const sales = index(sources.sales, 'sales', 'https://api.spatialest.com/v1/co/elpaso/sales-history/');
  if (cards.size !== sales.size) throw Error('Unmatched El Paso schedules');
  for (const [id, card] of cards) {
    const history = sales.get(id);
    const data = JSON.parse(tools.readText(card));
    if (!history || data.id !== id || data.parcel?.header?.par !== id)
      throw Error('Unmatched El Paso schedule');
    // The transform checks every row against this ID, including conflicts
    // within a table. An empty history is still a complete response.
    await emit({
      record_key: id,
      parcel: { parcel_identifier: id },
      captures: [{ from: card, name: 'card' }, { from: history, name: 'sales' }],
    });
  }
}
