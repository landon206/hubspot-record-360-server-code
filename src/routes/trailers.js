import { Router } from 'express';
import {
  getCustomObjectRecord,
  getAssociatedContactIds,
  getContact,
  updateContact,
  updateCustomObjectRecord,
} from '../services/hubspot.js';
import {
  createUnit,
  createOneTimeUser,
  getUnitByReferenceNumber,
  updateUnitByReferenceNumber,
} from '../services/record360.js';

const router = Router();

const TRAILER_OBJECT_TYPE_ID = '2-63928455';

// Record360 location for one-time users
const R360_LOCATION_ID = '1000008017';

const emptyToNull = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());

function toYear(v) {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) && n >= 1800 && n <= 9999 ? n : null;
}

// HubSpot Trailer properties -> Record360 unit payload
export function mapTrailerToUnit(p) {
  const vin = emptyToNull(p.vin);
  const make = emptyToNull(p.make);
  const model = emptyToNull(p.trailer_model);
  const year = toYear(p.year);
  const serial = emptyToNull(p.reefer_serial_number);
  const category = emptyToNull(p.trailer_type);

  return {
    reference_number: emptyToNull(p.trailer_number),
    make,
    model,
    year,
    extended_data: {
      VIN: vin,
      MAKE: make,
      YEAR: year === null ? null : String(year),
      Model: model,
      CATEGORY: category,
      'SERIAL NUMBER': serial,
    },
  };
}

async function handleTrailerCreated(event) {
  const { objectTypeId, objectId } = event;

  console.log(`Fetching HubSpot trailer record ${objectTypeId}/${objectId}`);
  const record = await getCustomObjectRecord(objectTypeId, objectId);
  console.log('Fetched trailer properties:', JSON.stringify(record.properties, null, 2));

  const unit = mapTrailerToUnit(record.properties);
  if (!unit.reference_number) {
    console.error(`Trailer ${objectId} has no trailer_number; skipping Record360 unit creation`);
    return;
  }

  console.log('Creating Record360 unit:', JSON.stringify(unit, null, 2));
  const result = await createUnit(unit);
  console.log(`Record360 create unit response (${result.status}):`, JSON.stringify(result.body, null, 2));

  if (!result.ok) {
    throw new Error(`Record360 create unit failed for trailer ${objectId}: ${result.status}`);
  }
}

// Normalise a phone number to E.164; assumes US/Canada when no country code is given
function toE164(raw) {
  const v = emptyToNull(raw);
  if (!v) return null;
  const digits = v.replace(/\D/g, '');
  if (v.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `+${digits}`;
}

async function handleAssociatedContactsChange(event) {
  // objectId in the webhook payload is the Trailer record ID
  const { objectTypeId, objectId: trailerId } = event;
  console.log(`Trailer ${trailerId} ${event.propertyName} changed to ${event.propertyValue}; sending one-time user SMS to associated contacts`);

  // 0. trailer_number -> Record360 reference_number
  console.log(`Fetching HubSpot trailer record ${objectTypeId}/${trailerId} (trailer_number)`);
  const trailer = await getCustomObjectRecord(objectTypeId, trailerId, ['trailer_number']);
  const trailerNumber = emptyToNull(trailer.properties?.trailer_number);
  console.log(`Trailer ${trailerId} trailer_number: ${trailerNumber}`);
  if (!trailerNumber) {
    console.error(`Trailer ${trailerId} has no trailer_number; skipping one-time user creation`);
    return;
  }

  // 1. Associated contacts of this trailer
  console.log(`Fetching contacts associated with trailer = ${trailerId}`);
  const contactIds = await getAssociatedContactIds(objectTypeId, trailerId);
  console.log(`Associated contact IDs for trailer ${trailerId}:`, contactIds);
  if (contactIds.length === 0) {
    console.log(`Trailer ${trailerId} has no associated contacts; nothing to do`);
    return;
  }

  // 2. Fetch and log each contact
  let smsSentCount = 0;
  for (const contactId of contactIds) {
    try {
      const contact = await getContact(contactId);
      console.log(`Fetched contact ${contactId} record:`, JSON.stringify(contact, null, 2));

      const p = contact.properties || {};

      const email = emptyToNull(p.email);
      const phone = toE164(p.phone || p.mobilephone);
      if (!email && !phone) {
        console.error(`Contact ${contactId} has no email or phone; skipping one-time user creation`);
        continue;
      }

      // 3. Create the Record360 one-time user (R360 sends the SMS/email)
      const user = { location_id: R360_LOCATION_ID, transaction_limit: 1 };
      if (email) user.email = email;
      if (phone) user.phone_number = phone;

      const payload = { user, reference_number: trailerNumber, notify_user: true };

      console.log('Creating Record360 one-time user:', JSON.stringify(payload, null, 2));
      const result = await createOneTimeUser(payload);
      console.log(`Record360 one-time user response (${result.status}):`, JSON.stringify(result.body, null, 2));

      if (!result.ok) {
        console.error(`Record360 one-time user failed for contact ${contactId} (trailer ${trailerId}): ${result.status}`);
        continue;
      }
      smsSentCount++;

      // 4. Mark the contact as sent
      const smsStatus = `Yes - sent at ${new Date().toISOString()}`;
      await updateContact(contactId, { sms_send_via_api: smsStatus });
      console.log(`Contact ${contactId} sms_send_via_api set to "${smsStatus}"`);
    } catch (err) {
      console.error(`Failed to process contact ${contactId} for trailer ${trailerId}:`, err.message);
    }
  }

  // 5. Record on the trailer when the SMS went out (only if at least one contact was sent the link)
  if (smsSentCount > 0) {
    const smsDate = `sent at - ${new Date().toISOString()}`;
    try {
      await updateCustomObjectRecord(objectTypeId, trailerId, { record_360_sms_date: smsDate });
      console.log(`Trailer ${trailerId} record_360_sms_date set to "${smsDate}" (${smsSentCount} contact(s) sent)`);
    } catch (err) {
      console.error(`Failed to set record_360_sms_date on trailer ${trailerId}:`, err.message);
    }
  } else {
    console.log(`No SMS sent for trailer ${trailerId}; record_360_sms_date not changed`);
  }
}

async function handleReeferHoursChange(event) {
  const { objectTypeId, objectId: trailerId } = event;
  console.log(`Trailer ${trailerId} reefer_hours changed`);

  // 1. Fetch the trailer's reefer_hours and trailer_number from HubSpot
  console.log(`Fetching HubSpot trailer record ${objectTypeId}/${trailerId} (reefer_hours, trailer_number)`);
  const trailer = await getCustomObjectRecord(objectTypeId, trailerId, ['reefer_hours', 'trailer_number']);
  const p = trailer.properties || {};
  console.log(`Trailer ${trailerId} properties:`, JSON.stringify(p, null, 2));

  const trailerNumber = emptyToNull(p.trailer_number);
  if (!trailerNumber) {
    console.error(`Trailer ${trailerId} has no trailer_number; skipping Record360 hours update`);
    return;
  }
  const hours = Number.parseFloat(p.reefer_hours);
  if (!Number.isFinite(hours)) {
    console.error(`Trailer ${trailerId} reefer_hours "${p.reefer_hours}" is not a number; skipping Record360 hours update`);
    return;
  }

  // 2. Check the unit exists in Record360 (reference_number = trailer_number)
  console.log(`Looking up Record360 unit by reference_number ${trailerNumber}`);
  const found = await getUnitByReferenceNumber(trailerNumber);
  console.log(`Record360 unit lookup response (${found.status}):`, JSON.stringify(found.body, null, 2));
  if (!found.ok) {
    console.error(`Record360 unit ${trailerNumber} not found or lookup failed (${found.status}); skipping hours update`);
    return;
  }

  // 3. Update hours_decimal on the unit
  const update = { hours_decimal: hours };
  console.log(`Updating Record360 unit ${trailerNumber}:`, JSON.stringify(update));
  const result = await updateUnitByReferenceNumber(trailerNumber, update);
  console.log(`Record360 unit update response (${result.status}):`, JSON.stringify(result.body, null, 2));

  if (!result.ok) {
    throw new Error(`Record360 hours update failed for unit ${trailerNumber}: ${result.status}`);
  }
  console.log(`Record360 unit ${trailerNumber} hours_decimal updated successfully to ${hours}`);
}

const SEND_TO_WEBHOOK_DELAY_MS = 5_000;
const QUARTERLY_TRIGGER_DELAY_MS = 60_000;

// send_to_webhook = true (after the 5 s delay):
// SMS to associated contacts, clear send_to_webhook, clear quarterly_inspection_trigger_workflow,
// wait 1 minute, then set it to "YES - <timestamp>" so the HubSpot workflow re-enrolls
async function handleSendToWebhook(event) {
  const { objectTypeId, objectId: trailerId } = event;

  // 1. One-time user + SMS to every associated contact
  try {
    await handleAssociatedContactsChange(event);
  } catch (err) {
    console.error(`send_to_webhook: SMS step failed for trailer ${trailerId}:`, err.message);
  }

  // 2. Clear send_to_webhook
  console.log(`Clearing send_to_webhook on trailer ${trailerId}`);
  await updateCustomObjectRecord(objectTypeId, trailerId, { send_to_webhook: '' });
  console.log(`Trailer ${trailerId} send_to_webhook cleared`);

  // 3. Clear quarterly_inspection_trigger_workflow
  console.log(`Clearing quarterly_inspection_trigger_workflow on trailer ${trailerId}`);
  await updateCustomObjectRecord(objectTypeId, trailerId, { quarterly_inspection_trigger_workflow: '' });
  console.log(`Trailer ${trailerId} quarterly_inspection_trigger_workflow cleared; waiting ${QUARTERLY_TRIGGER_DELAY_MS / 1000}s`);

  // 4. After 1 minute, set it to "YES - <timestamp>". The wait is outside the queue so other events aren't held up.
  setTimeout(() => {
    enqueue(`quarterly_inspection_trigger_workflow set (object ${trailerId})`, async () => {
      const value = `YES - ${new Date().toISOString()}`;
      await updateCustomObjectRecord(objectTypeId, trailerId, { quarterly_inspection_trigger_workflow: value });
      console.log(`Trailer ${trailerId} quarterly_inspection_trigger_workflow set to "${value}"`);
    });
  }, QUARTERLY_TRIGGER_DELAY_MS);
}

// HubSpot can fire object.creation and object.propertyChange in the same second
// (in one batch or as separate requests). Run jobs one at a time, with a short
// gap between them, so they never overlap.
const JOB_GAP_MS = 10;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let queue = Promise.resolve();

function enqueue(label, job) {
  queue = queue
    .then(() => job())
    .catch((err) => console.error(`Failed: ${label}:`, err.message))
    .then(() => wait(JOB_GAP_MS));
  return queue;
}

// POST /webhooks/trailers - HubSpot custom object (Trailer) webhook
router.post('/', (req, res) => {
  const events = Array.isArray(req.body) ? req.body : [req.body];

  // Acknowledge right away: HubSpot retries if it doesn't get a 2xx within 5 seconds
  res.status(200).json({ received: true, count: events.length });

  for (const event of events) {
    if (event?.objectTypeId !== TRAILER_OBJECT_TYPE_ID) {
      console.log(`Ignoring event ${event?.eventId}: objectTypeId ${event?.objectTypeId} is not the Trailer object`);
      continue;
    }
    if (!event.objectId) {
      console.error(`Event ${event.eventId} has no objectId`);
      continue;
    }

    if (event.subscriptionType === 'object.creation') {
      enqueue(`trailer creation (event ${event.eventId}, object ${event.objectId})`, () => handleTrailerCreated(event));
    } else if (event.subscriptionType === 'object.propertyChange') {
      if (event.propertyName === 'associated_contacts') {
        const count = Number.parseInt(event.propertyValue, 10);
        if (!(count > 0)) {
          console.log(`Ignoring event ${event.eventId}: associated_contacts=${event.propertyValue}`);
          continue;
        }
        enqueue(`associated_contacts change (event ${event.eventId}, object ${event.objectId})`, () =>
          handleAssociatedContactsChange(event)
        );
      } else if (event.propertyName === 'resend_sms_link') {
        if (String(event.propertyValue).toLowerCase() !== 'true') {
          console.log(`Ignoring event ${event.eventId}: resend_sms_link=${event.propertyValue}`);
          continue;
        }
        // Same flow as a new association: trailer_number -> associated contacts -> one-time user + SMS
        enqueue(`resend_sms_link (event ${event.eventId}, object ${event.objectId})`, () =>
          handleAssociatedContactsChange(event)
        );
      } else if (event.propertyName === 'send_to_webhook') {
        if (String(event.propertyValue).toLowerCase() !== 'true') {
          console.log(`Ignoring event ${event.eventId}: send_to_webhook=${event.propertyValue}`);
          continue;
        }
        // Wait 60 s before doing anything. The wait happens outside the queue so other events aren't held up.
        console.log(`send_to_webhook=true on trailer ${event.objectId}; waiting ${SEND_TO_WEBHOOK_DELAY_MS / 1000}s before processing`);
        setTimeout(() => {
          enqueue(`send_to_webhook (event ${event.eventId}, object ${event.objectId})`, () => handleSendToWebhook(event));
        }, SEND_TO_WEBHOOK_DELAY_MS);
      } else if (event.propertyName === 'reefer_hours') {
        enqueue(`reefer_hours change (event ${event.eventId}, object ${event.objectId})`, () =>
          handleReeferHoursChange(event)
        );
      } else {
        console.log(`Ignoring event ${event.eventId}: propertyName=${event.propertyName}`);
      }
    } else {
      console.log(`Ignoring event ${event.eventId}: subscriptionType=${event.subscriptionType}`);
    }
  }
});

export default router;
