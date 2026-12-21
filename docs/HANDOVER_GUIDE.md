# HERD Leasing – HubSpot ↔ Record360 Middleware
## Handover Guide

_Last updated: 2026-12-21_

This guide explains what this project does, how each piece of logic works, and how to set it up and look after it. It is written for someone with little coding experience: every flow is described step by step in plain language, and the file / line to look at is given in case you need to change something.

---

## Table of contents

- [HERD Leasing – HubSpot ↔ Record360 Middleware](#herd-leasing--hubspot--record360-middleware)
  - [Handover Guide](#handover-guide)
  - [Table of contents](#table-of-contents)
  - [1. The big picture](#1-the-big-picture)
  - [2. Words used in this guide](#2-words-used-in-this-guide)
  - [3. Where everything lives (files)](#3-where-everything-lives-files)
    - [Web addresses the server answers](#web-addresses-the-server-answers)
  - [4. Setup: what must be configured](#4-setup-what-must-be-configured)
    - [4.1 Secret settings (`.env` locally, "Environment" tab on Render)](#41-secret-settings-env-locally-environment-tab-on-render)
    - [4.2 Values written directly in the code (not secret)](#42-values-written-directly-in-the-code-not-secret)
    - [4.3 HubSpot app – webhook subscriptions](#43-hubspot-app--webhook-subscriptions)
    - [4.4 HubSpot workflow – quarterly inspection](#44-hubspot-workflow--quarterly-inspection)
    - [4.5 Record360 webhook](#45-record360-webhook)
    - [4.6 Running the server](#46-running-the-server)
  - [5. How the server handles every HubSpot webhook (the "front door")](#5-how-the-server-handles-every-hubspot-webhook-the-front-door)
  - [6. Flow 1 – New trailer created → Record360 unit](#6-flow-1--new-trailer-created--record360-unit)
    - [Steps](#steps)
    - [Field mapping (HubSpot → Record360)](#field-mapping-hubspot--record360)
    - [Logs you'll see](#logs-youll-see)
  - [7. Flow 2 – Contact associated with a trailer → SMS inspection link](#7-flow-2--contact-associated-with-a-trailer--sms-inspection-link)
    - [Steps](#steps-1)
    - [Important behaviour](#important-behaviour)
    - [Logs you'll see](#logs-youll-see-1)
  - [8. Flow 3 – "Resend SMS link" checkbox → SMS inspection link again](#8-flow-3--resend-sms-link-checkbox--sms-inspection-link-again)
    - [Steps](#steps-2)
    - [Important](#important)
  - [9. Flow 4 – "Send to webhook" checkbox → SMS + restart quarterly workflow](#9-flow-4--send-to-webhook-checkbox--sms--restart-quarterly-workflow)
    - [Why this flow exists](#why-this-flow-exists)
    - [Steps](#steps-3)
    - [Timeline](#timeline)
    - [Logs you'll see](#logs-youll-see-2)
    - [Important](#important-1)
  - [10. Flow 5 – Reefer hours changed → update hours in Record360](#10-flow-5--reefer-hours-changed--update-hours-in-record360)
    - [Steps](#steps-4)
    - [Logs you'll see](#logs-youll-see-3)
  - [11. Flow 6 – Record360 inspection completed → update HubSpot trailer](#11-flow-6--record360-inspection-completed--update-hubspot-trailer)
    - [Steps](#steps-5)
    - [Field mapping (Record360 → HubSpot trailer)](#field-mapping-record360--hubspot-trailer)
    - [Logs you'll see](#logs-youll-see-4)
    - [Important](#important-2)
  - [12. How the server logs in to Record360 (the two kinds of login)](#12-how-the-server-logs-in-to-record360-the-two-kinds-of-login)
    - [How the token works](#how-the-token-works)
  - [13. HubSpot property reference](#13-hubspot-property-reference)
    - [Trailer (custom object `2-63928455`)](#trailer-custom-object-2-63928455)
    - [Contact](#contact)
  - [14. Reading the logs](#14-reading-the-logs)
    - [Status codes](#status-codes)
  - [15. Troubleshooting](#15-troubleshooting)
  - [16. Known limitations and security to-dos](#16-known-limitations-and-security-to-dos)
  - [17. How to make common changes](#17-how-to-make-common-changes)

---

## 1. The big picture

HERD Leasing uses two systems:

- **HubSpot** – the CRM. Trailers (a custom object), Contacts (drivers/customers) and Deals live here.
- **Record360 (R360)** – the trailer inspection app. Drivers use it on their phone to inspect a trailer. Each trailer in Record360 is called a **unit**.

This project is a small **middleware server** that sits between them. It has no screens; it only listens for messages and calls the two systems' APIs.

```
   ┌──────────────┐   webhook (something changed)   ┌──────────────────────┐   API calls   ┌──────────────┐
   │   HubSpot    │ ──────────────────────────────► │  This server         │ ────────────► │  Record360   │
   │   (CRM)      │ ◄────────────────────────────── │  (Node.js on Render) │ ◄──────────── │  (R360)      │
   └──────────────┘   API calls (read / update)     └──────────────────────┘   webhook     └──────────────┘
```

In plain words:

1. Somebody changes something on a **Trailer** in HubSpot (creates it, adds a contact, ticks a checkbox, changes reefer hours).
2. HubSpot sends a short message (a **webhook**) to this server saying "trailer X changed property Y".
3. The server decides what to do based on **which property** changed, reads the extra details it needs from HubSpot, and then calls Record360 (and sometimes writes back to HubSpot).

It also works the other way round: when a driver finishes an inspection in Record360, Record360 sends a webhook to this server, and the server writes the inspection details onto the matching HubSpot trailer (Flow 6).

**Live server address:** `https://hubspot-record360-server.onrender.com`

---

## 2. Words used in this guide

| Word | Meaning |
|---|---|
| **Webhook** | An automatic message one system sends to another when something happens. Like a doorbell: "something changed on trailer 123". |
| **Endpoint / route** | A web address on this server that accepts webhooks, e.g. `/webhooks/trailers`. |
| **API** | The way a program talks to HubSpot or Record360 (read a record, update a record, create a user…). |
| **Payload** | The data inside a webhook or API call. |
| **Trailer object** | HERD's custom HubSpot object for trailers. Its internal ID is **`2-63928455`**. |
| **objectId** | The HubSpot record ID of a specific trailer (e.g. `67664145686`). It is **not** the trailer number. |
| **trailer_number** | The HubSpot property holding the trailer's number (e.g. `5366`). In Record360 this same value is the unit's **reference_number**. This is how the two systems are matched. |
| **Unit** | A trailer inside Record360. |
| **One-time user** | A temporary Record360 user that can do exactly **one** inspection. When created, Record360 itself texts (or emails) the driver a link to open the app. |
| **Queue** | The server processes jobs one at a time so two changes on the same trailer never clash. |
| **Logs** | The text lines the server prints while working. Visible in the Render dashboard → service → **Logs**. |
| **`.env`** | A private settings file holding passwords/keys. Never shared or committed to git. |

---

## 3. Where everything lives (files)

```
hubspot-record360-backend/
├── package.json                 – project info, start commands
├── .env                         – secret keys (NOT in git)
├── docs/HANDOVER_GUIDE.md       – this guide
└── src/
    ├── server.js                – starts the server, connects the web addresses to the code
    ├── routes/
    │   ├── trailers.js          – ALL the HubSpot trailer logic (flows 1–5). The main file.
    │   ├── inspection.js        – Record360 inspection webhook (flow 6): updates the HubSpot trailer
    │   └── test.js              – /test address, used to check the server is alive
    └── services/
        ├── hubspot.js           – small helpers that call the HubSpot API (read / search / update records)
        └── record360.js         – small helpers that call the Record360 API (units, one-time users, login)
```

Rule of thumb: **"what happens and when"** is in `src/routes/trailers.js` (HubSpot → Record360) and `src/routes/inspection.js` (Record360 → HubSpot); **"how to talk to HubSpot / Record360"** is in `src/services/`.

### Web addresses the server answers

| Address | Who calls it | What it does |
|---|---|---|
| `GET /test` | You (browser) | Returns `ok: true`. Use it to check the server is running. |
| `POST /test` | Anyone | Logs whatever is sent. Handy for testing. |
| `POST /webhooks/trailers` | **HubSpot** | All trailer webhooks (flows 1–5). |
| `POST /inspection` | **Record360** | Inspection webhooks (flow 6). |

---

## 4. Setup: what must be configured

### 4.1 Secret settings (`.env` locally, "Environment" tab on Render)

| Name | What it is |
|---|---|
| `PORT` | Port the server runs on. Render sets this automatically. |
| `HUBSPOT_ACCESS_TOKEN` | HubSpot **private app** access token. The private app needs permission to **read and write** the Trailer custom object and **read and write** Contacts. |
| `RECORD_360_KEYID` | Record360 API key **ID** (used for units). |
| `RECORD_360_API` | Record360 API key **secret** (used for units). |
| `R360_USER_EMAIL` | Record360 login email (used to get a new login token for one-time users). |
| `R360_USERPASSWORD` | Record360 login password (same purpose). |

If any of these are missing, the log will say e.g. `HUBSPOT_ACCESS_TOKEN is not set`.

### 4.2 Values written directly in the code (not secret)

In `src/routes/trailers.js` near the top:

| Name | Value | Meaning |
|---|---|---|
| `TRAILER_OBJECT_TYPE_ID` | `2-63928455` | HubSpot Trailer object. Webhooks from any other object are ignored. |
| `R360_LOCATION_ID` | `1000008017` | Record360 location given to every one-time user. |
| `SEND_TO_WEBHOOK_DELAY_MS` | `5_000` (5 seconds) | Wait before processing `send_to_webhook` (flow 4). |
| `QUARTERLY_TRIGGER_DELAY_MS` | `60_000` (1 minute) | Wait between clearing and re-setting the quarterly trigger (flow 4). |
| `JOB_GAP_MS` | `10` (milliseconds) | Small pause between queued jobs. |

In `src/routes/inspection.js` near the top:

| Name | Value | Meaning |
|---|---|---|
| `TRAILER_OBJECT_TYPE_ID` | `2-63928455` | HubSpot Trailer object searched in Flow 6. |
| `INSPECTION_DATE_TIMEZONE` | `UTC` | Time zone used to work out the calendar day for `inspection_creation_time` (Flow 6). Can be changed to e.g. `America/Chicago`. |

### 4.3 HubSpot app – webhook subscriptions

In the HubSpot developer app, the webhook **target URL** is:

```
https://hubspot-record360-server.onrender.com/webhooks/trailers
```

Subscriptions needed on the **Trailer** object (`2-63928455`):

| Subscription type | Property | Used by |
|---|---|---|
| Object creation | – | Flow 1 |
| Property change | `associated_contacts` | Flow 2 |
| Property change | `resend_sms_link` | Flow 3 |
| Property change | `send_to_webhook` | Flow 4 |
| Property change | `reefer_hours` | Flow 5 |

### 4.4 HubSpot workflow – quarterly inspection

Flow 4 restarts a HubSpot workflow by changing `quarterly_inspection_trigger_workflow`. For this to work, in that workflow:

- **Enrollment trigger:** `quarterly_inspection_trigger_workflow` **contains** `YES` (or "is known"). It must *not* be "is equal to YES", because the value includes a timestamp.
- **Re-enrollment:** turned **on** for that same trigger.

### 4.5 Record360 webhook

Record360 support must be asked to send inspection webhooks to:

```
https://hubspot-record360-server.onrender.com/inspection
```

### 4.6 Running the server

- On Render: start command `npm start` (runs `node src/server.js`).
- On your own computer: `npm install` once, then `npm run dev` (restarts automatically when files change).
- Check it is alive: open `https://hubspot-record360-server.onrender.com/test` in a browser.

---

## 5. How the server handles every HubSpot webhook (the "front door")

Every HubSpot webhook arrives at `POST /webhooks/trailers`. A webhook looks like this:

```json
{
  "subscriptionType": "object.propertyChange",
  "objectId": 67664145686,
  "objectTypeId": "2-63928455",
  "propertyName": "reefer_hours",
  "propertyValue": "420.5",
  "eventId": 100
}
```

What the server does, in order:

1. **Answers HubSpot immediately** with "OK, received" (status 200). HubSpot re-sends the webhook if it doesn't get an answer within 5 seconds, so the real work happens *after* answering.
2. HubSpot may send several events in one message; each event is handled separately.
3. **Is it a Trailer?** If `objectTypeId` is not `2-63928455` → ignored.
4. **Does it have an objectId?** If not → logged as an error and skipped.
5. **Decide what to do** (this is the main "if" logic):

```
Is it "object.creation"?                      → Flow 1  (create unit in Record360)

Is it "object.propertyChange"?
   propertyName = associated_contacts
        value is 1 or more                    → Flow 2  (SMS to contacts)
        value is 0 / not a number             → ignored
   propertyName = resend_sms_link
        value is true                         → Flow 3  (SMS to contacts again)
        anything else                         → ignored
   propertyName = send_to_webhook
        value is true                         → Flow 4  (wait 5 s, SMS, reset props, restart workflow)
        anything else (incl. empty)           → ignored
   propertyName = reefer_hours                → Flow 5  (update hours in Record360)
   any other property                         → ignored

Any other subscription type                   → ignored
```

6. **The queue.** HubSpot can send two webhooks in the same second (for example "trailer created" and "contact associated"). To stop them clashing, every job goes into a single line (queue) and runs **one at a time**, with a 10 ms gap between jobs. If one job fails, the error is logged and the next job still runs.

> Note: "ignored" events are still logged, with a line starting `Ignoring event …`, so you can always see why nothing happened.

> Note: HubSpot's "Test" button sends `objectId: 123` and `propertyValue: "sample-value"`. Those are fake, so they are either ignored or fail to find a trailer. Always test with a real trailer.

---

## 6. Flow 1 – New trailer created → Record360 unit

**Trigger:** a new Trailer record is created in HubSpot.
**Result:** a matching **unit** is created in Record360.
**Code:** `handleTrailerCreated` in `src/routes/trailers.js`.

### Steps

1. Read the new trailer from HubSpot, with these properties: `vin`, `make`, `trailer_model`, `year`, `reefer_serial_number`, `trailer_number`, `trailer_type`.
2. Build the Record360 unit using the mapping below. Empty values become `null` (blank).
3. **If `trailer_number` is empty → stop** (Record360 requires a reference number).
4. Send it to Record360 (`POST /v3/units`) and log Record360's answer.

### Field mapping (HubSpot → Record360)

| HubSpot trailer property | Record360 unit field |
|---|---|
| `trailer_number` | `reference_number` (the matching key) |
| `make` | `make` **and** `extended_data.MAKE` |
| `trailer_model` | `model` **and** `extended_data.Model` |
| `year` | `year` (as a number) **and** `extended_data.YEAR` |
| `vin` | `extended_data.VIN` |
| `reefer_serial_number` | `extended_data["SERIAL NUMBER"]` |
| `trailer_type` | `extended_data.CATEGORY` |

Example of what is sent:

```json
{
  "reference_number": "5366",
  "make": "Great Dane",
  "model": "3000R",
  "year": 2015,
  "extended_data": {
    "VIN": "1GRAA0626FW700689",
    "MAKE": "Great Dane",
    "YEAR": "2015",
    "Model": "3000R",
    "CATEGORY": "Reefer",
    "SERIAL NUMBER": "TAL91591428"
  }
}
```

**Why is VIN only in `extended_data`?** Record360's main `vin` field rejects anything that is not exactly 17 valid characters, so it is safer to store it in `extended_data`.

**Year** is only sent if it is a real year (1800–9999); otherwise it is blank.

### Logs you'll see

```
Fetching HubSpot trailer record 2-63928455/67664145686
Fetched trailer properties: { … }
Creating Record360 unit: { … }
Record360 create unit response (201): { … }
```
`201` = created successfully.

---

## 7. Flow 2 – Contact associated with a trailer → SMS inspection link

**Trigger:** the trailer's `associated_contacts` count changes to **1 or more** (someone links a contact to the trailer). A value of `0` is ignored.
**Result:** every contact linked to the trailer gets a Record360 **one-time user**, Record360 texts them the inspection link for that trailer, and the trailer's `record_360_sms_date` records when it was sent.
**Code:** `handleAssociatedContactsChange` in `src/routes/trailers.js`. (Flows 3 and 4 reuse this same code.)

### Steps

1. **Get the trailer number.** Read the trailer's `trailer_number` from HubSpot.
   - If it is empty → stop (Record360 needs it so the app opens on the right trailer).
2. **Get the linked contacts.** Ask HubSpot for all contacts associated with this trailer.
   - If none → stop.
3. **For each contact** (usually one, sometimes two or more):
   1. Read the contact: `email`, `phone`, `mobilephone`, `firstname`, `lastname`, `sms_send_via_api`.
   2. Pick the phone: `phone`, or `mobilephone` if `phone` is empty. It is converted to international format; numbers without a country code are treated as US/Canada, e.g. `(555) 123-4567` → `+15551234567`.
   3. If the contact has **neither** email nor phone → skip this contact.
   4. **Create the one-time user** in Record360 (`POST /api/users/one_time_user`):
      ```json
      {
        "user": {
          "location_id": "1000008017",
          "transaction_limit": 1,
          "email": "driver@example.com",
          "phone_number": "+15551234567"
        },
        "reference_number": "5366",
        "notify_user": true
      }
      ```
      - `transaction_limit: 1` → the user can do one inspection only.
      - `reference_number` → the trailer number, so the app opens on that trailer.
      - `notify_user: true` → Record360 sends the link. If a phone number is present it sends an **SMS**, otherwise an **email**.
   5. If Record360 says it worked → write on the HubSpot **contact**:
      `sms_send_via_api = "Yes - sent at 2026-12-10T14:46:33.923Z"` (time is UTC).
      This property is **only a log** of the last time a link was sent. It does not stop future sends.
   6. If Record360 says it failed → logged; the contact is **not** marked as sent.
   7. If anything goes wrong with one contact, the others are still processed.
4. **Record the send on the trailer.** After all contacts are done, if **at least one** SMS was sent, write on the HubSpot **trailer**:
   `record_360_sms_date = "sent at - 2026-12-18T09:42:45.596Z"` (time is UTC).
   - Written **once** per run, however many contacts were texted.
   - If no SMS went out (no contacts, no phone/email, Record360 failed), it is **not** changed.

### Important behaviour

- **Every** associated contact is texted each time this runs. If a second contact is added to a trailer later, the count changes again and the **first contact is texted again too**.
- Texting one-time users is a **paid Record360 feature** on HERD's plan.

### Logs you'll see

```
Trailer 67664145686 associated_contacts changed to 1; sending one-time user SMS to associated contacts
Fetching HubSpot trailer record 2-63928455/67664145686 (trailer_number)
Trailer 67664145686 trailer_number: 5366
Fetching contacts associated with trailer = 67664145686
Associated contact IDs for trailer 67664145686: [ '501' ]
Fetched contact 501 record: { … }
Creating Record360 one-time user: { … }
Record360 one-time user response (201): { "user": { … }, "url": "https://launch.record360.com/…" }
Contact 501 sms_send_via_api set to "Yes - sent at …"
Trailer 67664145686 record_360_sms_date set to "sent at - …" (1 contact(s) sent)
```
If nothing was sent: `No SMS sent for trailer 67664145686; record_360_sms_date not changed`.

---

## 8. Flow 3 – "Resend SMS link" checkbox → SMS inspection link again

**Trigger:** the trailer's `resend_sms_link` property is set to **true**.
**Result:** exactly the same as Flow 2 – every associated contact gets a new one-time user and SMS.
**Code:** the `resend_sms_link` branch in the webhook handler, which calls `handleAssociatedContactsChange`.

### Steps

1. If the value is anything other than `true` (e.g. `false`) → ignored.
2. Otherwise → run all the steps of [Flow 2](#7-flow-2--contact-associated-with-a-trailer--sms-inspection-link).

### Important

The server does **not** untick `resend_sms_link` afterwards. HubSpot only sends a webhook when a value **changes**, so to resend again someone (or a HubSpot workflow) must set it back to `false` first, then to `true`.

---

## 9. Flow 4 – "Send to webhook" checkbox → SMS + restart quarterly workflow

**Trigger:** the trailer's `send_to_webhook` checkbox is set to **true**.
**Result:** contacts are texted, the checkbox is cleared, and the HubSpot quarterly inspection workflow is restarted for this trailer.
**Code:** `handleSendToWebhook` in `src/routes/trailers.js`.

### Why this flow exists

A HubSpot workflow sends the quarterly inspection reminder 3 months after a trailer enrolls. To start that 3-month clock again, the trailer must **re-enroll**. HubSpot only re-enrolls a record when its trigger property changes from "not matching" to "matching". So the server clears `quarterly_inspection_trigger_workflow`, waits, and then fills it again with a new value.

### Steps

1. If the value is anything other than `true` → ignored. (This includes the empty value the server itself writes in step 4, so the server never triggers itself.)
2. **Wait 5 seconds** before doing anything.
3. **Send the SMS** – all the steps of [Flow 2](#7-flow-2--contact-associated-with-a-trailer--sms-inspection-link). If this fails, steps 4–6 still run.
4. **Clear `send_to_webhook`** on the trailer (set to empty), so it can be ticked again next time.
5. **Clear `quarterly_inspection_trigger_workflow`** on the trailer (set to empty).
6. **Wait 1 minute**, then set `quarterly_inspection_trigger_workflow` to
   `YES - 2026-12-10T14:46:33.923Z` (current time, UTC).
   The new timestamp means the value is always different, so HubSpot always sees a real change and re-enrolls the trailer.

Other webhooks keep being processed during both waits.

### Timeline

```
0 s      send_to_webhook ticked → webhook arrives → HubSpot gets "OK"
5 s      SMS sent to all associated contacts
         send_to_webhook cleared
         quarterly_inspection_trigger_workflow cleared
~65 s    quarterly_inspection_trigger_workflow = "YES - <time>"  → HubSpot workflow re-enrolls
```

### Logs you'll see

```
send_to_webhook=true on trailer 67664145686; waiting 5s before processing
Trailer 67664145686 send_to_webhook changed to true; sending one-time user SMS to associated contacts
… (Flow 2 logs) …
Clearing send_to_webhook on trailer 67664145686
Trailer 67664145686 send_to_webhook cleared
Clearing quarterly_inspection_trigger_workflow on trailer 67664145686
Trailer 67664145686 quarterly_inspection_trigger_workflow cleared; waiting 60s
Trailer 67664145686 quarterly_inspection_trigger_workflow set to "YES - …"
```

### Important

The waits only exist in the server's memory. If Render restarts the server during a wait (deploy, crash, free-plan sleep), that job is lost. Signs: `send_to_webhook` still ticked, or `quarterly_inspection_trigger_workflow` left empty. Fix by hand: untick and re-tick `send_to_webhook`, or type a `YES - …` value into the quarterly property.

---

## 10. Flow 5 – Reefer hours changed → update hours in Record360

**Trigger:** the trailer's `reefer_hours` property changes.
**Result:** the matching Record360 unit's `hours_decimal` is updated to the same number.
**Code:** `handleReeferHoursChange` in `src/routes/trailers.js`.

### Steps

1. Read the trailer's `reefer_hours` and `trailer_number` from HubSpot.
2. If `trailer_number` is empty → stop.
3. If `reefer_hours` is empty or not a number → stop. (Clearing hours in HubSpot does **not** clear them in Record360.)
4. **Check the unit exists** in Record360: `GET /v3/units/by_reference_number/{trailer_number}`.
   - Not found → stop and log it.
5. **Update the unit:** `PATCH /v3/units/by_reference_number/{trailer_number}` with
   ```json
   { "hours_decimal": 420.5 }
   ```
6. Log Record360's answer and a success line.

### Logs you'll see

```
Trailer 67664145686 reefer_hours changed
Trailer 67664145686 properties: { "reefer_hours": "420.5", "trailer_number": "946TEST" }
Looking up Record360 unit by reference_number 946TEST
Record360 unit lookup response (200): { … }
Updating Record360 unit 946TEST: {"hours_decimal":420.5}
Record360 unit update response (200): { … }
Record360 unit 946TEST hours_decimal updated successfully to 420.5
```

---

## 11. Flow 6 – Record360 inspection completed → update HubSpot trailer

**Trigger:** a driver finishes an inspection in Record360, and Record360 sends an `inspection.created` webhook to `POST /inspection`.
**Result:** the matching HubSpot trailer is updated with the inspection details (damage, inspector, location, department, inspection type, date).
**Code:** `src/routes/inspection.js` (`handleInspectionCreated`).

A Record360 webhook looks like this (shortened):

```json
{
  "id": "1001",
  "type": "inspection.created",
  "data": {
    "id": "430",
    "unit": { "reference_number": "5366" },
    "damage_present": false,
    "user": { "username": "richzaldivar1@gmail.com|herd leasing|herd leasing" },
    "location": { "name": "Herd Leasing - Drivers" },
    "department": { "name": "Leasing" },
    "workflow": { "name": "Quarterly Inspection" },
    "created_at": "2026-09-25T18:14:30.273Z"
  }
}
```

### Steps

1. **Answer Record360 immediately** with "OK" and log the full webhook body.
2. **Check the type.** If `type` is not `inspection.created` → ignored (logged as `Ignoring Record360 event …`).
3. **Get the trailer number** from `data.unit.reference_number`. If it is missing → stop.
4. **Find the trailer in HubSpot** using the HubSpot **search** API: trailers where `trailer_number` **equals** the reference number.
   - **Not found** → log `No trailer found in HubSpot with trailer_number … ; hence not updating` and stop.
   - **More than one found** → log a warning listing them and update the first one.
5. **Work out the inspector's name** from `data.user.username`:
   1. Record360 sends it as `email|company|company`. Only the email (the part before the first `|`) is used.
   2. Search HubSpot **contacts** for that email.
   3. If a contact is found and has a name → use `First Last` (e.g. `Richard Zaldivar`).
   4. Otherwise (no contact, no name, or the search failed) → use the email.
6. **Update the trailer** in HubSpot with the mapping below, and log HubSpot's answer.

### Field mapping (Record360 → HubSpot trailer)

| Record360 webhook field | HubSpot trailer property | Notes |
|---|---|---|
| `data.unit.reference_number` | *(used to find the trailer by `trailer_number`)* | Not written |
| `data.damage_present` | `damage_present` | Sent as `true` / `false` |
| `data.user.username` | `inspection_u` | Contact's name if found, otherwise the email (see step 5) |
| `data.location.name` | `current_location_city_st` | |
| `data.department.name` | `department__inspection` | |
| `data.workflow.name` | `inspection_type` | e.g. `Quarterly Inspection` |
| `data.created_at` | `inspection_creation_time` | Date only, e.g. `2026-09-25` (see below) |

- A field that is **missing** from the webhook is simply **not sent**, so it never wipes an existing HubSpot value.
- **Why date only?** `inspection_creation_time` is a date-only property in HubSpot, which rejects any value that has a time in it (error: `… not midnight!`). The server therefore sends just the calendar day, worked out in the time zone set by `INSPECTION_DATE_TIMEZONE` (currently `UTC`).

Example of what is sent to HubSpot:

```json
{
  "damage_present": "false",
  "inspection_u": "Richard Zaldivar",
  "current_location_city_st": "Herd Leasing - Drivers",
  "department__inspection": "Leasing",
  "inspection_type": "Quarterly Inspection",
  "inspection_creation_time": "2026-09-25"
}
```

### Logs you'll see

```
--- Record360 inspection webhook received ---
Body: { … }
Inspection 430 created for unit reference_number 5366
Searching HubSpot trailers for trailer_number = 5366
HubSpot trailer search returned 1 result(s)
Found HubSpot trailer 56690729837 for trailer_number 5366
Searching HubSpot contacts for email richzaldivar1@gmail.com
Contact 901 found for richzaldivar1@gmail.com: Richard Zaldivar
Updating HubSpot trailer 56690729837: { … }
HubSpot trailer 56690729837 updated: { … }
```

### Important

- **Time zone:** with `UTC`, an inspection done late in the evening US time is already the next day in UTC, so the date may be one day ahead. Set `INSPECTION_DATE_TIMEZONE` to HERD's time zone (e.g. `America/Chicago`) to use the local day.
- **Property types:** if any value does not fit its HubSpot property type (e.g. a workflow name that is not an option of the `inspection_type` dropdown), HubSpot rejects the **whole** update and the error is logged as `Failed to process Record360 inspection …`.
- **Search delay:** a trailer created in HubSpot only a few seconds earlier may not be found by search yet.
- The webhook body is used directly; the inspection is not re-read from Record360.

---

## 12. How the server logs in to Record360 (the two kinds of login)

Record360 has two separate APIs, and each one uses a different login:

| Used for | Login type | Where it comes from |
|---|---|---|
| Units (Flow 1 create, Flow 5 lookup/update) | API key **ID + secret** | `.env`: `RECORD_360_KEYID`, `RECORD_360_API` |
| One-time users / SMS (Flows 2, 3, 4) | **Token** (`Authorization: Token …`) | See below |

### How the token works

- A starting token is pasted in `src/services/record360.js` (`USER_ENDPOINT_TOKEN`).
- If that token is empty, **or** Record360 rejects it (status `401`, meaning expired or invalid), the server automatically:
  1. logs in at `POST /api/users/authenticate` with `R360_USER_EMAIL` + `R360_USERPASSWORD`,
  2. receives a fresh token,
  3. retries the request once with it,
  4. keeps using the new token until the server restarts.
- Logs when this happens:
  ```
  Record360 rejected the user endpoint token (401); renewing and retrying /one_time_user
  Requesting new Record360 user endpoint token
  Record360 user endpoint token renewed
  ```

---

## 13. HubSpot property reference

### Trailer (custom object `2-63928455`)

| Property (internal name) | Type | Read / written by server | Purpose |
|---|---|---|---|
| `trailer_number` | text | read | Trailer number = Record360 `reference_number`. **Key that links the two systems.** |
| `vin` | text | read | Flow 1 |
| `make` | text | read | Flow 1 |
| `trailer_model` | text | read | Flow 1 |
| `year` | text/number | read | Flow 1 |
| `reefer_serial_number` | text | read | Flow 1 |
| `trailer_type` | text/dropdown | read | Flow 1 (→ CATEGORY) |
| `associated_contacts` | number (calculated) | webhook trigger | Flow 2 |
| `resend_sms_link` | checkbox | webhook trigger | Flow 3 |
| `send_to_webhook` | checkbox | webhook trigger; **cleared** by server | Flow 4 |
| `quarterly_inspection_trigger_workflow` | single-line text | **cleared then set** by server | Flow 4 – restarts the quarterly workflow |
| `reefer_hours` | number | webhook trigger + read | Flow 5 |
| `record_360_sms_date` | single-line text | **written** | Flows 2/3/4 – `sent at - <time>` whenever an SMS goes out |
| `damage_present` | checkbox (true/false) | **written** | Flow 6 |
| `inspection_u` | single-line text | **written** | Flow 6 – inspector's name (or email) |
| `current_location_city_st` | single-line text | **written** | Flow 6 – Record360 location name |
| `department__inspection` | single-line text | **written** | Flow 6 – Record360 department name |
| `inspection_type` | text / dropdown | **written** | Flow 6 – Record360 workflow name |
| `inspection_creation_time` | date (date only) | **written** | Flow 6 – inspection date |

### Contact

| Property | Read / written | Purpose |
|---|---|---|
| `email` | read | One-time user email |
| `phone` | read | One-time user SMS number (first choice) |
| `mobilephone` | read | SMS number if `phone` is empty |
| `firstname`, `lastname` | read | Flows 2/3/4: logged only. Flow 6: used as the inspector's name in `inspection_u` |
| `sms_send_via_api` | **written** (single-line text) | Log: `Yes - sent at <time>` after each successful send |

---

## 14. Reading the logs

On Render: open the service → **Logs**. Every step prints a line. Useful searches:

| Search for | Shows |
|---|---|
| `Ignoring event` | Webhooks that were received but deliberately not acted on, with the reason |
| `response (` | Every answer from Record360, with its status code |
| `Failed` | Errors |
| `skipping` | A step stopped because data was missing (no trailer number, no phone/email, etc.) |
| `sms_send_via_api set` | SMS sends that succeeded (per contact) |
| `record_360_sms_date set` | SMS sends recorded on the trailer |
| `Record360 inspection webhook received` | Inspections coming in from Record360 (Flow 6) |
| `No trailer found in HubSpot` | Inspection whose trailer number doesn't match any HubSpot trailer |

### Status codes

| Code | Meaning |
|---|---|
| 200 / 201 | Success (201 = created) |
| 400 / 422 | Record360/HubSpot didn't like the data (look at the response body for the reason) |
| 401 | Login/token rejected |
| 403 | Permission missing (e.g. HubSpot private app lacks a scope) |
| 404 | Record not found (wrong ID / unit doesn't exist) |
| 429 | Too many requests – try again later |
| 500+ | The other system had a problem |

---

## 15. Troubleshooting

| Symptom | Likely cause | What to check |
|---|---|---|
| Nothing appears in the logs at all | HubSpot isn't sending to the right URL, or the server is down/asleep | Open `/test` in a browser; check the HubSpot app's target URL and subscriptions |
| `Ignoring event … objectTypeId … is not the Trailer object` | Subscription is on the wrong object | Subscriptions must be on the Trailer object `2-63928455` |
| `HUBSPOT_ACCESS_TOKEN is not set` (or other `… is not set`) | Missing setting | Render → Environment |
| `HubSpot GET … failed: 401/403` | Token wrong or missing permission | HubSpot private app token and scopes (trailer + contacts, read + write) |
| `has no trailer_number; skipping` | Trailer's `trailer_number` is empty | Fill it in on the trailer |
| `has no email or phone; skipping` | Contact has no contact details | Fill in email or phone on the contact |
| `Record360 create unit response (422)` | Unit already exists, or bad data | Read the response body |
| `Record360 unit … not found` | No unit with that trailer number in Record360 | Check the unit exists and the numbers match exactly |
| `Record360 authenticate failed` | Wrong Record360 email/password | `R360_USER_EMAIL`, `R360_USERPASSWORD` |
| SMS not received but response was 201 | SMS is a paid feature / phone format | Check HERD's Record360 plan; check the phone number |
| Quarterly workflow didn't re-enroll | Workflow trigger/re-enrollment settings | Trigger must be "contains YES" or "is known", re-enrollment ON |
| `send_to_webhook` still ticked / quarterly property empty | Server restarted during a wait | Re-tick, or set the value by hand (see Flow 4) |
| `Failed to set record_360_sms_date` | Property missing or not a text property | `record_360_sms_date` must exist on the trailer as single-line text |
| `No trailer found in HubSpot with trailer_number …` (Flow 6) | Record360 unit number ≠ HubSpot `trailer_number` | Make the two numbers match exactly (spaces and capitals count) |
| `… not midnight!` / `INVALID_DATE` | A date-only HubSpot property received a time | Already handled for `inspection_creation_time`; check any other date property being written |
| `Property values were not valid` (Flow 6) | A value doesn't fit the property type (e.g. dropdown option missing) | Read which property is named in the error; add the option or change the type |
| Inspector shows an email instead of a name | No HubSpot contact with that email, or the contact has no name | Create / fix the contact in HubSpot |

---

## 16. Known limitations and security to-dos

1. **A Record360 token is written in the code** (`USER_ENDPOINT_TOKEN` in `src/services/record360.js`). If the code is on GitHub, that token is visible there. Better: leave it empty (the server logs in by itself) or move it to an environment variable.
2. **Record360 API keys were shared in chat during development.** They should be rotated (replaced) in Record360.
3. **Waits and the queue live in memory.** A restart during a wait loses that job (see Flow 4). Running more than one copy of the server would break the "one job at a time" guarantee.
4. **Duplicate units.** If HubSpot re-sends a "trailer created" webhook, Record360 will refuse the second unit (already exists). Harmless, but it shows as an error. Record360's "upsert" endpoint could be used instead.
5. **Re-texting.** Flows 2/3/4 text **every** associated contact each time they run.
6. **Times are UTC** in `sms_send_via_api`, `record_360_sms_date` and `quarterly_inspection_trigger_workflow`. `inspection_creation_time` uses the UTC day unless `INSPECTION_DATE_TIMEZONE` is changed.
7. **Flow 6 uses the webhook body as-is.** It doesn't re-read the inspection from Record360, and doesn't attach the PDF report or set a next-inspection due date yet.

---

## 17. How to make common changes

> Before any change: make a copy / commit in git, so it can be undone.
> After any change: redeploy on Render and watch the logs while testing on a real trailer.

| I want to… | Where | What to change |
|---|---|---|
| Change the Record360 location for one-time users | `src/routes/trailers.js` | `R360_LOCATION_ID` |
| Change the 5-second wait in Flow 4 | `src/routes/trailers.js` | `SEND_TO_WEBHOOK_DELAY_MS` (milliseconds: 5 s = `5_000`) |
| Change the 1-minute wait in Flow 4 | `src/routes/trailers.js` | `QUARTERLY_TRIGGER_DELAY_MS` (1 min = `60_000`) |
| Read an extra trailer property in Flow 1 | `src/services/hubspot.js` | add it to `TRAILER_PROPERTIES`, then use it in `mapTrailerToUnit` |
| Read an extra contact property | `src/services/hubspot.js` | add it to `CONTACT_PROPERTIES` |
| Change what is sent to Record360 for a new unit | `src/routes/trailers.js` | `mapTrailerToUnit` |
| Temporarily stop SMS sending | `src/routes/trailers.js` | comment out (`//`) the `createOneTimeUser` call in `handleAssociatedContactsChange` |
| Change which Record360 field goes to which trailer property (Flow 6) | `src/routes/inspection.js` | `mapInspectionToTrailer` |
| Use HERD's local day for the inspection date | `src/routes/inspection.js` | `INSPECTION_DATE_TIMEZONE` (e.g. `'America/Chicago'`) |
| React to a new trailer property | `src/routes/trailers.js` | add an `else if (event.propertyName === '…')` branch in the webhook handler, and subscribe to that property in the HubSpot app |

---