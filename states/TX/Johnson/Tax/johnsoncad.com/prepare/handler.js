const endpoint = 'https://johnsoncad.com/wp-json/wp/v2/pages/8151'
const query = id => ({ parcel: [id], _fields: ['content.rendered'] })
const valid = id => typeof id === 'string' && /^\d{3}\.\d{4}\.\d{5}$/.test(id)

// The public property-search shortcode emits a stylesheet before WordPress's JSON.
// Preserve the entire reply and parse only the rendered record in its envelope.
function detail(body, id) {
  if (!valid(id) || /\b(?:nonce|sessionid|access_token|password|authorization)\b/i.test(body))
    throw Error('Invalid account or unexpected session data')
  const html = JSON.parse(body.replace(/^\s*<style>[^<]*<\/style>\s*/, '')).content.rendered
  const ids = [...html.matchAll(/class="cadps-parcel-id">Property ID: (\d+)</g)]
  const geo = [...html.matchAll(/<th>Geographic ID<\/th><td>([^<]*)<\/td>/g)]
  if (ids.length !== 1 || ids[0][1] !== id.replaceAll('.', '') || geo.length !== 1 ||
      geo[0][1] !== id || !html.includes('class="is-current" href="https://johnsoncad.com/property-search/?parcel=' + id + '">Current<'))
    throw Error('Missing or conflicting Johnson CAD property')
  return html
}

export async function fetch({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !valid(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only parcel_id as a Johnson CAD geographic account')
  const reply = await tools.http.request({
    method: 'GET', url: endpoint, multiValueQueryString: query(input.parcel_id),
  })
  if (reply.status !== 200) throw Error('Johnson CAD HTTP ' + reply.status)
  detail(reply.text(), input.parcel_id)
  await tools.capture.save('appraisal', reply)
}
