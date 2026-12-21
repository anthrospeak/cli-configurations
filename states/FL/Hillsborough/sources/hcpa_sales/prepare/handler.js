// Hillsborough County, FL — Property Appraiser (HCPA) bulk allsales.dbf ZIP archive.
// Official downloads portal: https://downloads.hcpafl.org/Default.aspx
// Archived reference artifact (Counties-trasform-scripts@62b7710cbb30dc7bf0fb50f5704b15c6770e2211):
//   allsales_09_18_2026.zip (contains allsales.dbf, ~680 MB uncompressed).
// Supports two mutually exclusive acquisition parameters (never guesses filenames or URLs):
//   1. params.url      — direct official HTTPS allsales*.zip URL on downloads.hcpafl.org
//                        streamed via tools.capture.download('sales', { url }).
//   2. params.filename — exact dated lowercase filename (allsales_MM_DD_YYYY.zip) resolved
//                        once from https://downloads.hcpafl.org/Default.aspx via tools.http.get
//                        and built-in tools.cheerio, then streamed by the host via
//                        tools.capture.download('sales-MM-DD-YYYY', { url, postback: { target, filename } })
//                        using only public __EVENTTARGET and empty __EVENTARGUMENT.

const SOURCE_ID = 'hcpa_sales';
const CAPTURE_NAME = 'sales';
const OFFICIAL_HOST = 'downloads.hcpafl.org';
const PORTAL_PATH = '/Default.aspx';
const PORTAL_URL = `https://${OFFICIAL_HOST}${PORTAL_PATH}`;
const RUN_RE = /^bulk-[0-9a-f]{40}$/;
const DATED_FILENAME_RE = /^allsales_(\d{2})_(\d{2})_(\d{4})\.zip$/;
const POSTBACK_HREF_RE = /^javascript:__doPostBack\(\s*'([^']*)'\s*,\s*'([^']*)'\s*\);?$/;
const GRID_TARGET_RE = /^grdFiles(?:\$[A-Za-z][A-Za-z0-9_]{0,31}){2,6}$/;
const MAX_GRID_TARGET_LEN = 128;
const ALLOWED_HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function normalizeMediaType(value) {
  return value.split(';')[0].trim().toLowerCase();
}

function validateInput(input) {
  if (!isPlainObject(input)) {
    throw new Error(`Expected bulk fetch input object for ${SOURCE_ID}`);
  }
  for (const key of Object.keys(input)) {
    if (key !== 'request_identifier' && key !== 'run') {
      throw new Error(`Unexpected input field "${key}" for ${SOURCE_ID}`);
    }
  }
  if (typeof input.request_identifier !== 'string' || input.request_identifier !== SOURCE_ID) {
    throw new Error(`Expected input.request_identifier to equal "${SOURCE_ID}"`);
  }
  if (input.run !== undefined && (typeof input.run !== 'string' || !RUN_RE.test(input.run))) {
    throw new Error(`Invalid input.run for ${SOURCE_ID}; expected "bulk-" followed by 40 lowercase hex chars`);
  }
}

function validateArtifactUrl(raw) {
  if (typeof raw !== 'string' || !raw || /[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw new Error(`params.url must be a non-empty HTTPS URL string for ${SOURCE_ID}`);
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid params.url for ${SOURCE_ID}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`params.url must use https for ${SOURCE_ID}`);
  }
  if (parsed.hostname !== OFFICIAL_HOST) {
    throw new Error(`params.url host must be ${OFFICIAL_HOST} for ${SOURCE_ID}`);
  }
  if (
    parsed.port !== '' ||
    /^https:\/\/[^/?#]*:\d+/i.test(raw) ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error(`params.url must not include port, credentials, or fragment for ${SOURCE_ID}`);
  }
  if (
    raw.includes('\\') ||
    /(?:^|\/)\.\.(?:\/|\?|$)|%2e%2e/i.test(raw) ||
    parsed.pathname.includes('\\') ||
    parsed.pathname.split('/').includes('..') ||
    !/^\/(?:.+\/)?allsales(?:[_-][0-9A-Za-z_-]+)?\.zip$/i.test(parsed.pathname)
  ) {
    throw new Error(`params.url must point to an official allsales*.zip artifact on ${OFFICIAL_HOST} for ${SOURCE_ID}`);
  }
  return parsed.href;
}

function validatePortalFilename(raw) {
  if (typeof raw !== 'string' || !raw || /[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw new Error(`params.filename must be a non-empty lowercase dated filename string for ${SOURCE_ID}`);
  }
  const m = DATED_FILENAME_RE.exec(raw);
  if (!m) {
    throw new Error(`params.filename must match exact lowercase allsales_MM_DD_YYYY.zip for ${SOURCE_ID}`);
  }
  const [, mm, dd, yyyy] = m;
  const year = Number(yyyy);
  const month = Number(mm);
  const day = Number(dd);
  if (year < 1900 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`params.filename contains out-of-range calendar date "${raw}" for ${SOURCE_ID}`);
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    throw new Error(`params.filename contains invalid calendar date "${raw}" for ${SOURCE_ID}`);
  }
  return {
    filename: raw,
    captureName: `${CAPTURE_NAME}-${mm}-${dd}-${yyyy}`,
  };
}

function validateParams(params) {
  if (!isPlainObject(params)) {
    throw new Error(`Missing params object with required params.url or params.filename for ${SOURCE_ID}`);
  }
  for (const key of Object.keys(params)) {
    if (key !== 'url' && key !== 'filename') {
      throw new Error(`Unexpected params field "${key}" for ${SOURCE_ID}`);
    }
  }
  const hasUrl = Object.prototype.hasOwnProperty.call(params, 'url');
  const hasFilename = Object.prototype.hasOwnProperty.call(params, 'filename');
  if (hasUrl && hasFilename) {
    throw new Error(`params.url and params.filename are mutually exclusive for ${SOURCE_ID}`);
  }
  if (!hasUrl && !hasFilename) {
    throw new Error(`Missing required params.url or params.filename for ${SOURCE_ID}`);
  }
  if (hasUrl) {
    return { mode: 'url', url: validateArtifactUrl(params.url) };
  }
  return { mode: 'filename', ...validatePortalFilename(params.filename) };
}

function validatePortalUrl(raw, label, baseUrl) {
  if (typeof raw !== 'string' || !raw || /[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw new Error(`Invalid ${label} for ${SOURCE_ID}`);
  }
  if (
    raw.includes('\\') ||
    /(?:^|\/)\.\.(?:\/|\?|$)|%2e%2e/i.test(raw) ||
    /^(?:https?:)?\/\/[^/?#]*:\d+/i.test(raw)
  ) {
    throw new Error(`Unsafe ${label} "${raw}" for ${SOURCE_ID}`);
  }
  let parsed;
  try {
    parsed = baseUrl === undefined ? new URL(raw) : new URL(raw, baseUrl);
  } catch {
    throw new Error(`Malformed ${label} "${raw}" for ${SOURCE_ID}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https for ${SOURCE_ID}`);
  }
  if (parsed.hostname !== OFFICIAL_HOST) {
    throw new Error(`${label} host must be ${OFFICIAL_HOST} for ${SOURCE_ID}`);
  }
  if (parsed.port !== '' || parsed.username !== '' || parsed.password !== '') {
    throw new Error(`${label} must not include port or credentials for ${SOURCE_ID}`);
  }
  if (parsed.pathname !== PORTAL_PATH || parsed.search !== '' || parsed.hash !== '' || parsed.href !== PORTAL_URL) {
    throw new Error(`${label} must resolve to ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  return parsed.href;
}

function validatePortalBaseHref(raw) {
  if (typeof raw !== 'string' || !raw || /[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw new Error(`Invalid base[href] on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  if (
    raw.includes('\\') ||
    /(?:^|\/)\.\.(?:\/|\?|$)|%2e%2e/i.test(raw) ||
    /^(?:https?:)?\/\/[^/?#]*:\d+/i.test(raw)
  ) {
    throw new Error(`Unsafe base[href] "${raw}" on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  let parsed;
  try {
    parsed = new URL(raw, PORTAL_URL);
  } catch {
    throw new Error(`Malformed base[href] "${raw}" on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== OFFICIAL_HOST ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    (parsed.pathname !== '/' && parsed.pathname !== PORTAL_PATH)
  ) {
    throw new Error(`Unexpected base[href] "${raw}" on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  return parsed.href;
}

function validatePortalResponse(res) {
  if (!res || typeof res !== 'object') {
    throw new Error(`Malformed HTTP response from ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  if (res.status !== 200) {
    throw new Error(`Expected HTTP 200 from ${PORTAL_URL} for ${SOURCE_ID}, received HTTP ${res.status}`);
  }
  if (res.url !== undefined) {
    validatePortalUrl(res.url, 'portal response URL');
  }

  let sawContentType = false;
  if (res.type !== undefined) {
    if (typeof res.type !== 'string' || !ALLOWED_HTML_TYPES.has(normalizeMediaType(res.type))) {
      throw new Error(`Expected HTML response type from ${PORTAL_URL} for ${SOURCE_ID}, received "${res.type}"`);
    }
    sawContentType = true;
  }
  if (res.headers !== undefined) {
    if (!isPlainObject(res.headers)) {
      throw new Error(`Malformed response headers from ${PORTAL_URL} for ${SOURCE_ID}`);
    }
    for (const [name, value] of Object.entries(res.headers)) {
      if (name.toLowerCase() !== 'content-type') continue;
      if (typeof value !== 'string' || !ALLOWED_HTML_TYPES.has(normalizeMediaType(value))) {
        throw new Error(`Expected HTML content-type from ${PORTAL_URL} for ${SOURCE_ID}, received "${value}"`);
      }
      sawContentType = true;
    }
  }
  if (!sawContentType) {
    throw new Error(`Missing HTML content-type from ${PORTAL_URL} for ${SOURCE_ID}`);
  }

  if (typeof res.text !== 'function') {
    throw new Error(`Portal response from ${PORTAL_URL} is missing text() reader for ${SOURCE_ID}`);
  }
  const html = res.text();
  if (typeof html !== 'string' || !html.trim()) {
    throw new Error(`Empty HTML response from ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  return html;
}

function resolvePortalPostback(html, filename, cheerio) {
  const $ = cheerio.load(html);

  const bases = $('base[href]');
  if (bases.length > 1) {
    throw new Error(`Ambiguous base[href] elements on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  const resolveBase = bases.length === 1 ? validatePortalBaseHref(bases.first().attr('href')) : PORTAL_URL;

  const forms = $('form#form1');
  if (forms.length !== 1) {
    throw new Error(`Expected exactly one form#form1 on ${PORTAL_URL} for ${SOURCE_ID}, found ${forms.length}`);
  }
  const form = forms.first();
  const formEl = form.get(0);

  const method = form.attr('method');
  if (typeof method !== 'string' || method.trim().toLowerCase() !== 'post') {
    throw new Error(`Expected form#form1 method="post" on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  const enctype = form.attr('enctype');
  if (enctype !== undefined && (typeof enctype !== 'string' || enctype.trim().toLowerCase() !== 'application/x-www-form-urlencoded')) {
    throw new Error(`Unsupported form#form1 enctype "${enctype}" on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  const actionUrl = validatePortalUrl(form.attr('action'), 'form#form1 action', resolveBase);

  const matched = [];
  $('a').each((_, el) => {
    const text = normalizeText($(el).text());
    if (text.toLowerCase() !== filename) return;
    if (text !== filename) {
      throw new Error(`Portal link text "${text}" does not match exact lowercase filename "${filename}" on ${PORTAL_URL} for ${SOURCE_ID}`);
    }
    if ($(el).closest('form').get(0) !== formEl) {
      throw new Error(`Portal link for "${filename}" is outside form#form1 on ${PORTAL_URL} for ${SOURCE_ID}`);
    }
    matched.push(el);
  });

  if (matched.length === 0) {
    throw new Error(`File "${filename}" not found on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  if (matched.length > 1) {
    throw new Error(`Ambiguous portal listing: found ${matched.length} links for "${filename}" on ${PORTAL_URL} for ${SOURCE_ID}`);
  }

  const matchedEl = matched[0];
  const rawHref = $(matchedEl).attr('href');
  if (typeof rawHref !== 'string' || !rawHref.trim()) {
    throw new Error(`Portal link for "${filename}" is missing href on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  const postbackMatch = POSTBACK_HREF_RE.exec(rawHref.trim());
  if (!postbackMatch) {
    throw new Error(`Portal link for "${filename}" has malformed __doPostBack href on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  const [, target, eventArg] = postbackMatch;
  if (eventArg !== '') {
    throw new Error(`Portal link for "${filename}" has unsupported non-empty __doPostBack event argument on ${PORTAL_URL} for ${SOURCE_ID}`);
  }
  if (!target || target.length > MAX_GRID_TARGET_LEN || !GRID_TARGET_RE.test(target)) {
    throw new Error(`Portal link for "${filename}" has unsafe or unexpected grid target "${target}" on ${PORTAL_URL} for ${SOURCE_ID}`);
  }

  $('a[href]').each((_, el) => {
    if (el === matchedEl) return;
    const otherHref = $(el).attr('href');
    if (typeof otherHref !== 'string') return;
    const otherMatch = POSTBACK_HREF_RE.exec(otherHref.trim());
    if (otherMatch && otherMatch[1] === target) {
      throw new Error(`Ambiguous grid postback target "${target}" is referenced by multiple links on ${PORTAL_URL} for ${SOURCE_ID}`);
    }
  });

  return { url: actionUrl, target, filename };
}

export async function fetch({ input, params, tools }) {
  validateInput(input);
  const modeSpec = validateParams(params);
  if (typeof tools?.capture?.download !== 'function') {
    throw new Error(`Bulk source ${SOURCE_ID} requires tools.capture.download(name, spec)`);
  }
  if (modeSpec.mode === 'url') {
    const { url } = modeSpec;
    await tools.capture.download(CAPTURE_NAME, { url });
    return;
  }
  if (typeof tools?.http?.get !== 'function') {
    throw new Error(`Bulk source ${SOURCE_ID} portal mode requires tools.http.get(url)`);
  }
  if (typeof tools?.cheerio?.load !== 'function') {
    throw new Error(`Bulk source ${SOURCE_ID} portal mode requires tools.cheerio.load(html)`);
  }
  const res = await tools.http.get(PORTAL_URL);
  const html = validatePortalResponse(res);
  const { url, target, filename } = resolvePortalPostback(html, modeSpec.filename, tools.cheerio);
  await tools.capture.download(modeSpec.captureName, { url, postback: { target, filename } });
}
