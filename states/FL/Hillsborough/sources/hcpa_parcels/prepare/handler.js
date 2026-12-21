// Hillsborough County, FL — Property Appraiser (HCPA) ArcGIS FeatureServer layer 0 (Parcels).
// Official endpoint (Counties-trasform-scripts@62b7710cbb30dc7bf0fb50f5704b15c6770e2211):
//   https://services.arcgis.com/apTfC6SUmnNfnxuF/arcgis/rest/services/HCPA_Parcels_Daily/FeatureServer/0/query
// Fetches each OBJECTID-ordered page exactly once via tools.http + tools.capture.save, preserving
// every page's exact originating request without re-downloading.

const SOURCE_ID = 'hcpa_parcels';
const QUERY_URL = 'https://services.arcgis.com/apTfC6SUmnNfnxuF/arcgis/rest/services/HCPA_Parcels_Daily/FeatureServer/0/query';
const OUT_FIELDS = '*';
const DEFAULT_PAGE_SIZE = 2000;
const MAX_PAGE_SIZE = 2000;
const DEFAULT_MAX_PAGES = 2000;
const MAX_ALLOWED_PAGES = 5000;
const MAX_ALLOWED_DRIFT = 100;
const MAX_VERIFICATION_IDS = 25;
const VERIFICATION_ID_RE = /^[0-9]{10}$/;
const RUN_RE = /^bulk-[0-9a-f]{40}$/;
const ALLOWED_PARAMS = new Set(['page_size', 'max_pages', 'max_count_drift', 'verification_ids']);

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

function validateVerificationIds(raw) {
  if (raw === undefined) {
    return null;
  }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_VERIFICATION_IDS) {
    throw new Error(`params.verification_ids must be an array of 1..${MAX_VERIFICATION_IDS} unique 10-digit string FOLIOs for ${SOURCE_ID}`);
  }
  const seen = new Set();
  for (let i = 0; i < raw.length; i++) {
    const id = raw[i];
    if (typeof id !== 'string' || !VERIFICATION_ID_RE.test(id)) {
      throw new Error(`params.verification_ids[${i}] must be an exact 10-digit string FOLIO (no trimming or number coercion) for ${SOURCE_ID}`);
    }
    if (seen.has(id)) {
      throw new Error(`params.verification_ids contains duplicate FOLIO entries for ${SOURCE_ID}`);
    }
    seen.add(id);
  }
  return [...seen].sort();
}

function validateParams(params) {
  if (params === undefined || params === null) {
    return { pageSize: DEFAULT_PAGE_SIZE, maxPages: DEFAULT_MAX_PAGES, maxCountDrift: 0, verificationIds: null };
  }
  if (!isPlainObject(params)) {
    throw new Error(`params must be a JSON object for ${SOURCE_ID}`);
  }
  for (const key of Object.keys(params)) {
    if (!ALLOWED_PARAMS.has(key)) {
      throw new Error(`Unexpected params field "${key}" for ${SOURCE_ID}`);
    }
  }
  let pageSize = DEFAULT_PAGE_SIZE;
  if (params.page_size !== undefined) {
    if (!Number.isInteger(params.page_size) || params.page_size < 1 || params.page_size > MAX_PAGE_SIZE) {
      throw new Error(`params.page_size must be an integer between 1 and ${MAX_PAGE_SIZE} for ${SOURCE_ID}`);
    }
    pageSize = params.page_size;
  }
  let maxPages = DEFAULT_MAX_PAGES;
  if (params.max_pages !== undefined) {
    if (!Number.isInteger(params.max_pages) || params.max_pages < 1 || params.max_pages > MAX_ALLOWED_PAGES) {
      throw new Error(`params.max_pages must be an integer between 1 and ${MAX_ALLOWED_PAGES} for ${SOURCE_ID}`);
    }
    maxPages = params.max_pages;
  }
  let maxCountDrift = 0;
  if (params.max_count_drift !== undefined) {
    if (!Number.isInteger(params.max_count_drift) || params.max_count_drift < 0 || params.max_count_drift > MAX_ALLOWED_DRIFT) {
      throw new Error(`params.max_count_drift must be an integer between 0 and ${MAX_ALLOWED_DRIFT} for ${SOURCE_ID}`);
    }
    maxCountDrift = params.max_count_drift;
  }
  const verificationIds = validateVerificationIds(params.verification_ids);
  return { pageSize, maxPages, maxCountDrift, verificationIds };
}

function parseArcgisJson(response, label) {
  if (!response || response.status !== 200) {
    throw new Error(`${SOURCE_ID} ${label}: HTTP ${response?.status ?? 'unknown'}`);
  }
  let data;
  try {
    data = response.json();
  } catch (err) {
    throw new Error(`${SOURCE_ID} ${label}: invalid JSON response (${err?.message ?? err})`);
  }
  if (!isPlainObject(data)) {
    throw new Error(`${SOURCE_ID} ${label}: expected JSON object`);
  }
  if (data.error) {
    throw new Error(`${SOURCE_ID} ${label}: ArcGIS error ${JSON.stringify(data.error)}`);
  }
  return data;
}

export async function fetch({ input, params, tools }) {
  validateInput(input);
  const { pageSize, maxPages, maxCountDrift, verificationIds } = validateParams(params);
  if (typeof tools?.http?.request !== 'function' || typeof tools?.capture?.save !== 'function') {
    throw new Error(`Bulk source ${SOURCE_ID} requires tools.http.request and tools.capture.save`);
  }

  const verificationSet = verificationIds ? new Set(verificationIds) : null;
  const baseWhere = verificationIds
    ? `FOLIO IN (${verificationIds.map((id) => `'${id}'`).join(',')})`
    : '1=1';

  const countResp = await tools.http.request({
    url: QUERY_URL,
    multiValueQueryString: {
      f: ['json'],
      returnCountOnly: ['true'],
      where: [baseWhere],
    },
  });
  const countBody = parseArcgisJson(countResp, 'count');
  const expectedCount = countBody.count;
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 1) {
    throw new Error(`${SOURCE_ID}: expected positive integer feature count from service, got ${JSON.stringify(expectedCount)}`);
  }
  if (verificationSet !== null && expectedCount + maxCountDrift < verificationSet.size) {
    throw new Error(`${SOURCE_ID}: incomplete verification subset — service reported ${expectedCount} rows for ${verificationSet.size} requested FOLIO anchors`);
  }

  let lastOid = null;
  let totalRows = 0;
  let pageNum = 0;
  let savedPages = 0;
  const seenFolios = verificationSet ? new Set() : null;

  for (;;) {
    pageNum += 1;
    if (pageNum > maxPages) {
      throw new Error(`${SOURCE_ID}: exceeded max_pages bound (${maxPages}) after fetching ${totalRows} of ${expectedCount} rows`);
    }
    const where = lastOid === null
      ? baseWhere
      : (verificationIds ? `${baseWhere} AND OBJECTID > ${lastOid}` : `OBJECTID > ${lastOid}`);
    const response = await tools.http.request({
      url: QUERY_URL,
      multiValueQueryString: {
        f: ['json'],
        orderByFields: ['OBJECTID ASC'],
        outFields: [OUT_FIELDS],
        resultRecordCount: [String(pageSize)],
        returnGeometry: ['false'],
        where: [where],
      },
    });
    const body = parseArcgisJson(response, `page ${pageNum}`);
    if (!Array.isArray(body.features)) {
      throw new Error(`${SOURCE_ID} page ${pageNum}: missing features array`);
    }
    const features = body.features;
    if (verificationSet !== null && body.exceededTransferLimit !== undefined && typeof body.exceededTransferLimit !== 'boolean') {
      throw new Error(`${SOURCE_ID} page ${pageNum}: invalid exceededTransferLimit (${JSON.stringify(body.exceededTransferLimit)}) in verification subset mode`);
    }
    if (verificationSet !== null && body.objectIdFieldName !== undefined && body.objectIdFieldName !== 'OBJECTID') {
      throw new Error(`${SOURCE_ID} page ${pageNum}: expected objectIdFieldName "OBJECTID" in verification subset mode, got ${JSON.stringify(body.objectIdFieldName)}`);
    }
    const more = body.exceededTransferLimit === true;
    if (features.length > pageSize) {
      throw new Error(`${SOURCE_ID} page ${pageNum}: received ${features.length} features exceeding requested page_size ${pageSize}`);
    }
    if (features.length === 0) {
      if (more) {
        throw new Error(`${SOURCE_ID} page ${pageNum}: exceededTransferLimit=true with 0 features`);
      }
      if (savedPages === 0) {
        throw new Error(`${SOURCE_ID}: layer returned 0 features (expected ${expectedCount})`);
      }
      if (verificationSet !== null) {
        throw new Error(`${SOURCE_ID} page ${pageNum}: empty page after advertised exceededTransferLimit=true continuation in verification subset mode`);
      }
      break;
    }

    const oidField = typeof body.objectIdFieldName === 'string' && body.objectIdFieldName ? body.objectIdFieldName : 'OBJECTID';
    for (let i = 0; i < features.length; i++) {
      const attrs = features[i]?.attributes;
      if (!isPlainObject(attrs)) {
        throw new Error(`${SOURCE_ID} page ${pageNum} feature[${i}]: missing attributes object`);
      }
      const oid = attrs[oidField];
      if (!Number.isSafeInteger(oid) || (verificationSet !== null && oid < 0)) {
        throw new Error(`${SOURCE_ID} page ${pageNum} feature[${i}]: invalid ${oidField} (${JSON.stringify(oid)})`);
      }
      if (lastOid !== null && oid <= lastOid) {
        throw new Error(`${SOURCE_ID} page ${pageNum} feature[${i}]: out-of-order or duplicate ${oidField} ${oid} after ${lastOid}`);
      }
      lastOid = oid;
      if (verificationSet !== null) {
        const folio = attrs.FOLIO;
        if (typeof folio !== 'string') {
          throw new Error(`${SOURCE_ID} page ${pageNum} feature[${i}]: expected string FOLIO in verification subset mode`);
        }
        if (!verificationSet.has(folio)) {
          throw new Error(`${SOURCE_ID} page ${pageNum} feature[${i}]: received unrequested FOLIO outside verification subset`);
        }
        if (seenFolios.has(folio)) {
          throw new Error(`${SOURCE_ID} page ${pageNum} feature[${i}]: duplicate FOLIO in verification subset`);
        }
        seenFolios.add(folio);
      }
    }

    totalRows += features.length;
    if (totalRows > expectedCount + maxCountDrift) {
      throw new Error(`${SOURCE_ID} page ${pageNum}: fetched ${totalRows} rows, exceeding expected count ${expectedCount} (+${maxCountDrift})`);
    }

    const captureName = `page-${String(pageNum).padStart(6, '0')}`;
    await tools.capture.save(captureName, response);
    savedPages += 1;

    if (!more) {
      break;
    }
  }

  if (savedPages === 0 || totalRows === 0) {
    throw new Error(`${SOURCE_ID}: no feature pages were saved`);
  }
  const diff = Math.abs(totalRows - expectedCount);
  if (diff > maxCountDrift) {
    throw new Error(`${SOURCE_ID}: incomplete or mismatched pagination — fetched ${totalRows} rows across ${savedPages} pages, service reported ${expectedCount}`);
  }
  if (verificationSet !== null && seenFolios.size !== verificationSet.size) {
    throw new Error(`${SOURCE_ID}: incomplete verification subset — fetched ${seenFolios.size} of ${verificationSet.size} requested FOLIO anchors`);
  }
}
