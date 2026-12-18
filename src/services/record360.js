const R360_BASE_URL = 'https://api.record360.com/v3';

function authHeaders() {
  const keyId = process.env.RECORD_360_KEYID;
  const keySecret = process.env.RECORD_360_API;
  if (!keyId || !keySecret) throw new Error('RECORD_360_KEYID / RECORD_360_API are not set');
  return { 'api-key-id': keyId, 'api-key-secret': keySecret };
}

// POST /v3/units - https://docs.record360.com/reference/createunit
export async function createUnit(unit) {
  const res = await fetch(`${R360_BASE_URL}/units`, {
    method: 'POST',
    headers: {
      ...authHeaders(),
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify(unit),
  });
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

// GET /v3/units/by_reference_number/{reference_number}
export async function getUnitByReferenceNumber(referenceNumber) {
  const res = await fetch(`${R360_BASE_URL}/units/by_reference_number/${encodeURIComponent(referenceNumber)}`, {
    headers: { ...authHeaders(), accept: 'application/json' },
  });
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

// PATCH /v3/units/by_reference_number/{reference_number}
export async function updateUnitByReferenceNumber(referenceNumber, data) {
  const res = await fetch(`${R360_BASE_URL}/units/by_reference_number/${encodeURIComponent(referenceNumber)}`, {
    method: 'PATCH',
    headers: { ...authHeaders(), accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

// ---------------------------------------------------------------------------
// R360 user endpoints (legacy /api/users/*) use "Authorization: Token <jwt>".
// Paste a token here for now; if it is empty or rejected (401), a new one is
// fetched from /api/users/authenticate and used from then on.
// ---------------------------------------------------------------------------
let USER_ENDPOINT_TOKEN = 'eyJraWQiOiJwU0J5ZER6TVdoVVRJeUpQY1VQNjRnIiwiYWxnIjoiUlMyNTYifQ.eyJzdWIiOiIxMDEzMjUiLCJpYXQiOjE3OTYzNzc2NjEsImF1ZCI6ImFwaSJ9.LeWFjXAK-5_tCa5V1FpMvP1-qm6RTzI-sjDqPzFC6abzqz5FZ3-pTjHywtO4oh3Y5LfdLwAD_mikg0M08UYkJ9RJy6JmmHHTmw4gCkoHyuuUYkP7eK-kJ3YOKzw40zyz9kH8W6LOnLd7MuHWhe3h4yY129__dWcQndRvkioz_YjKGY7hrYtMP7FOF3QFLwpcAcKUtoAO35WnHeytIz1R-K_AD4iHbnq9uZNs5Bur-3g94Uf1EWugfwVpujwdDmShgrtgk-pPSeR7dzDjFUJrAVcKF-ZG6HxYfa_Zb0VoiOslRAYxBBK3TaoFqpqb_4IJnKQ7wZH_DqI3pT5rPSAXrQ';

const R360_USERS_BASE_URL = 'https://api.record360.com/api/users';

// POST /api/users/authenticate - returns a fresh auth_token
async function authenticateUser() {
  const username = process.env.R360_USER_EMAIL;
  const password = process.env.R360_USERPASSWORD;
  if (!username || !password) throw new Error('R360_USER_EMAIL / R360_USERPASSWORD are not set');

  console.log('Requesting new Record360 user endpoint token');
  const res = await fetch(`${R360_USERS_BASE_URL}/authenticate`, {
    method: 'POST',
    headers: { Accept: 'application/json; version=1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: { username, password } }),
  });
  const body = await res.json().catch(() => null);

  if (!res.ok || !body?.auth_token) {
    throw new Error(`Record360 authenticate failed: ${res.status} ${JSON.stringify(body)}`);
  }
  USER_ENDPOINT_TOKEN = body.auth_token;
  console.log('Record360 user endpoint token renewed');
  return USER_ENDPOINT_TOKEN;
}

async function postUserEndpoint(path, payload, token) {
  const res = await fetch(`${R360_USERS_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json; version=1',
      'Content-Type': 'application/json',
      Authorization: `Token ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

// POST to a user endpoint; renews the token once if it is missing or rejected
async function callUserEndpoint(path, payload) {
  const token = USER_ENDPOINT_TOKEN || (await authenticateUser());
  let result = await postUserEndpoint(path, payload, token);

  if (result.status === 401) {
    console.log(`Record360 rejected the user endpoint token (401); renewing and retrying ${path}`);
    result = await postUserEndpoint(path, payload, await authenticateUser());
  }
  return result;
}

// POST /api/users/one_time_user
// Creates (or updates) a user that can create one inspection; R360 texts/emails the launch link.
export function createOneTimeUser(payload) {
  return callUserEndpoint('/one_time_user', payload);
}
