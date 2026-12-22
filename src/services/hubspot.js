const HUBSPOT_BASE_URL = 'https://api.hubapi.com';

export const TRAILER_PROPERTIES = [
  'vin',
  'make',
  'trailer_model',
  'year',
  'reefer_serial_number',
  'trailer_number',
  'trailer_type',
];

export const CONTACT_PROPERTIES = ['email', 'phone', 'mobilephone', 'firstname', 'lastname', 'sms_send_via_api'];

async function hubspotGet(path, query = {}) {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('HUBSPOT_ACCESS_TOKEN is not set');

  const url = new URL(`${HUBSPOT_BASE_URL}${path}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    const err = new Error(`HubSpot GET ${path} failed: ${res.status} ${JSON.stringify(body)}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

// GET a single custom object record with the requested properties
export function getCustomObjectRecord(objectTypeId, objectId, properties = TRAILER_PROPERTIES) {
  return hubspotGet(`/crm/v3/objects/${objectTypeId}/${objectId}`, { properties: properties.join(',') });
}

// GET the contact IDs associated with a custom object record (v4 associations API)
export async function getAssociatedContactIds(objectTypeId, objectId) {
  const body = await hubspotGet(`/crm/v4/objects/${objectTypeId}/${objectId}/associations/contacts`, { limit: '100' });
  return (body?.results || []).map((r) => String(r.toObjectId));
}

// GET a single contact with the requested properties
export function getContact(contactId, properties = CONTACT_PROPERTIES) {
  return hubspotGet(`/crm/v3/objects/contacts/${contactId}`, { properties: properties.join(',') });
}

// PATCH contact properties
export async function updateContact(contactId, properties) {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('HUBSPOT_ACCESS_TOKEN is not set');

  const res = await fetch(`${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/${contactId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ properties }),
  });
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    const err = new Error(`HubSpot PATCH contacts/${contactId} failed: ${res.status} ${JSON.stringify(body)}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

// PATCH custom object record properties (e.g. a Trailer)
export async function updateCustomObjectRecord(objectTypeId, objectId, properties) {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('HUBSPOT_ACCESS_TOKEN is not set');

  const res = await fetch(`${HUBSPOT_BASE_URL}/crm/v3/objects/${objectTypeId}/${objectId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ properties }),
  });
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    const err = new Error(`HubSpot PATCH ${objectTypeId}/${objectId} failed: ${res.status} ${JSON.stringify(body)}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

// Create a note and attach it to a record (e.g. a Trailer).
// bodyHtml is the note text (HubSpot notes accept simple HTML); timestamp is when it shows in the timeline.
export async function createNoteOnRecord(objectTypeId, objectId, bodyHtml, timestamp = new Date().toISOString()) {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('HUBSPOT_ACCESS_TOKEN is not set');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' };

  // 1. Create the note
  const res = await fetch(`${HUBSPOT_BASE_URL}/crm/v3/objects/notes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ properties: { hs_note_body: bodyHtml, hs_timestamp: timestamp } }),
  });
  const note = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(`HubSpot create note failed: ${res.status} ${JSON.stringify(note)}`);
    err.status = res.status;
    throw err;
  }

  // 2. Attach it to the record with HubSpot's default note association (no association type ID needed)
  const assocRes = await fetch(
    `${HUBSPOT_BASE_URL}/crm/v4/objects/notes/${note.id}/associations/default/${objectTypeId}/${objectId}`,
    { method: 'PUT', headers }
  );
  const assocBody = await assocRes.json().catch(() => null);
  if (!assocRes.ok) {
    const err = new Error(
      `HubSpot note ${note.id} created but associating it with ${objectTypeId}/${objectId} failed: ${assocRes.status} ${JSON.stringify(assocBody)}`
    );
    err.status = assocRes.status;
    throw err;
  }
  return note;
}

// POST search: find custom object records where trailer_number equals the given value
export async function searchTrailerByNumber(objectTypeId, trailerNumber, properties = ['trailer_number']) {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('HUBSPOT_ACCESS_TOKEN is not set');

  const res = await fetch(`${HUBSPOT_BASE_URL}/crm/v3/objects/${objectTypeId}/search`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filterGroups: [{ filters: [{ propertyName: 'trailer_number', operator: 'EQ', value: trailerNumber }] }],
      properties,
      limit: 10,
    }),
  });
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    const err = new Error(`HubSpot search ${objectTypeId} failed: ${res.status} ${JSON.stringify(body)}`);
    err.status = res.status;
    throw err;
  }
  return body; // { total, results: [{ id, properties }] }
}

// POST search: find contacts whose email equals the given value
export async function searchContactByEmail(email, properties = ['email', 'firstname', 'lastname']) {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('HUBSPOT_ACCESS_TOKEN is not set');

  const res = await fetch(`${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/search`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: email }] }],
      properties,
      limit: 1,
    }),
  });
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    const err = new Error(`HubSpot contact search failed: ${res.status} ${JSON.stringify(body)}`);
    err.status = res.status;
    throw err;
  }
  return body; // { total, results: [{ id, properties }] }
}
