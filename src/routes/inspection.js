import { Router } from 'express';
import { searchTrailerByNumber, updateCustomObjectRecord, searchContactByEmail } from '../services/hubspot.js';

const router = Router();

const TRAILER_OBJECT_TYPE_ID = '2-63928455';

// inspection_creation_time is a HubSpot date-only property: it must be a plain date (YYYY-MM-DD).
// The calendar day is taken in this time zone (e.g. 'America/Chicago'); 'UTC' keeps Record360's UTC day.
const INSPECTION_DATE_TIMEZONE = 'UTC';

// "2026-09-25T18:14:30.273Z" -> "2026-09-25"
function toHubSpotDate(isoDateTime) {
  const d = new Date(isoDateTime);
  if (Number.isNaN(d.getTime())) return undefined;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: INSPECTION_DATE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

// Record360 inspection -> HubSpot Trailer properties.
// Only values present in the webhook are sent, so a missing field never wipes a HubSpot value.
function mapInspectionToTrailer(inspection) {
  const props = {
    damage_present: inspection.damage_present,
    inspection_u: inspection.user?.username,
    current_location_city_st: inspection.location?.name,
    department__inspection: inspection.department?.name,
    inspection_type: inspection.workflow?.name,
    inspection_creation_time: inspection.created_at ? toHubSpotDate(inspection.created_at) : undefined,
  };

  const out = {};
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    out[key] = typeof value === 'boolean' ? String(value) : value;
  }
  return out;
}

// R360 username looks like "richzaldivar1@gmail.com|herd leasing|herd leasing".
// Take the email (part before the first "|"), look the contact up in HubSpot,
// and return "First Last" if found, otherwise the email.
async function resolveInspectorName(rawUsername) {
  if (!rawUsername) return null;
  const email = String(rawUsername).split('|')[0].trim();
  if (!email) return null;

  try {
    console.log(`Searching HubSpot contacts for email ${email}`);
    const search = await searchContactByEmail(email);
    const contact = search.results?.[0];
    const name = [contact?.properties?.firstname, contact?.properties?.lastname]
      .map((v) => (v || '').trim())
      .filter(Boolean)
      .join(' ');

    if (name) {
      console.log(`Contact ${contact.id} found for ${email}: ${name}`);
      return name;
    }
    console.log(contact ? `Contact ${contact.id} for ${email} has no name; using email` : `No contact found for ${email}; using email`);
  } catch (err) {
    console.error(`Contact search for ${email} failed; using email:`, err.message);
  }
  return email;
}

async function handleInspectionCreated(event) {
  const inspection = event.data || {};
  const trailerNumber = inspection.unit?.reference_number;
  console.log(`Inspection ${inspection.id} created for unit reference_number ${trailerNumber}`);

  if (!trailerNumber) {
    console.error(`Inspection ${inspection.id} has no unit.reference_number; not updating HubSpot`);
    return;
  }

  // 1. Find the HubSpot trailer whose trailer_number equals the R360 reference_number
  console.log(`Searching HubSpot trailers for trailer_number = ${trailerNumber}`);
  const search = await searchTrailerByNumber(TRAILER_OBJECT_TYPE_ID, trailerNumber);
  console.log(`HubSpot trailer search returned ${search.total} result(s)`);

  if (!search.results?.length) {
    console.log(`No trailer found in HubSpot with trailer_number ${trailerNumber}; hence not updating`);
    return;
  }
  if (search.results.length > 1) {
    console.warn(
      `More than one trailer has trailer_number ${trailerNumber} (IDs: ${search.results.map((r) => r.id).join(', ')}); updating the first one`
    );
  }
  const trailerId = search.results[0].id;
  console.log(`Found HubSpot trailer ${trailerId} for trailer_number ${trailerNumber}`);

  // 2. Update the trailer with the inspection data
  const properties = mapInspectionToTrailer(inspection);
  const inspector = await resolveInspectorName(inspection.user?.username);
  if (inspector) properties.inspection_u = inspector;
  console.log(`Updating HubSpot trailer ${trailerId}:`, JSON.stringify(properties, null, 2));
  const updated = await updateCustomObjectRecord(TRAILER_OBJECT_TYPE_ID, trailerId, properties);
  console.log(`HubSpot trailer ${trailerId} updated:`, JSON.stringify(updated.properties, null, 2));
}

// POST /inspection - Record360 inspection webhook
router.post('/', (req, res) => {
  console.log('--- Record360 inspection webhook received ---');
  console.log('Time:', new Date().toISOString());
  console.log('Body:', JSON.stringify(req.body, null, 2));

  // Answer Record360 straight away; the HubSpot work happens afterwards
  res.status(200).json({ received: true });

  const event = req.body || {};
  if (event.type !== 'inspection.created') {
    console.log(`Ignoring Record360 event ${event.id}: type=${event.type}`);
    return;
  }

  handleInspectionCreated(event).catch((err) => {
    console.error(`Failed to process Record360 inspection (event ${event.id}):`, err.message);
  });
});

export default router;
