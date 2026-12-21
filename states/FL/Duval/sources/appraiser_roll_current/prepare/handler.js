// Duval County, FL — Property Appraiser (DCPAO) current certified pipe-delimited real estate roll.
// Official data offerings page: https://www.jacksonville.gov/departments/property-appraiser/data-offerings
// Archived 2026 reference URL (Counties-trasform-scripts@62b7710cbb30dc7bf0fb50f5704b15c6770e2211):
//   https://www.jacksonville.gov/getContentAsset/e360b0bc-4d43-44bd-ab06-bbfd27bab350/135b97c9-84fa-4e82-b956-0fbccec4aa1f/DCPAO-REAL-ESTATE-PIPE-DELIMITED-TEXT-CERTIFIED-AS-OF-10-13-26.zip?language=en
// DCPAO rotates Kentico getContentAsset UUIDs per roll release, so params.url is required and never guessed.

const SOURCE_ID = 'appraiser_roll_current';
const CAPTURE_NAME = 'roll-current';
const OFFICIAL_HOST = 'www.jacksonville.gov';
const RUN_RE = /^bulk-[0-9a-f]{40}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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

function validateArtifactUrl(params) {
  if (!isPlainObject(params)) {
    throw new Error(`Missing params object with required official HTTPS artifact URL for ${SOURCE_ID}`);
  }
  for (const key of Object.keys(params)) {
    if (key !== 'url') {
      throw new Error(`Unexpected params field "${key}" for ${SOURCE_ID}`);
    }
  }
  const raw = params.url;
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
  if (parsed.port !== '' || parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') {
    throw new Error(`params.url must not include port, credentials, or fragment for ${SOURCE_ID}`);
  }
  if (
    raw.includes('\\') ||
    /(?:^|\/)\.\.(?:\/|\?|$)|%2e%2e/i.test(raw) ||
    parsed.pathname.includes('\\') ||
    parsed.pathname.split('/').includes('..') ||
    !/^\/.+\.zip$/i.test(parsed.pathname)
  ) {
    throw new Error(`params.url must point to an official .zip artifact path on ${OFFICIAL_HOST} for ${SOURCE_ID}`);
  }
  if (/SALES-FIXED-FORMAT/i.test(parsed.pathname)) {
    throw new Error(`params.url appears to be a sales artifact, not a certified pipe roll for ${SOURCE_ID}`);
  }
  return parsed.href;
}

export async function fetch({ input, params, tools }) {
  validateInput(input);
  const url = validateArtifactUrl(params);
  if (typeof tools?.capture?.download !== 'function') {
    throw new Error(`Bulk source ${SOURCE_ID} requires tools.capture.download(name, { url })`);
  }
  await tools.capture.download(CAPTURE_NAME, { url });
}
