# HERD Leasing – HubSpot ↔ Record360 Middleware
## Handover Guide

_Last updated: 2026-12-22_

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
    - [4.4 Record360 webhook](#44-record360-webhook)
    - [4.5 Running the server](#45-running-the-server)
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
  - [9. Flow 4 – Reefer hours changed → update hours in Record360](#9-flow-4--reefer-hours-changed--update-hours-in-record360)
    - [Steps](#steps-3)
    - [Logs you'll see](#logs-youll-see-2)
  - [10. Flow 5 – Record360 inspection completed → update HubSpot trailer](#10-flow-5--record360-inspection-completed--update-hubspot-trailer)
    - [Steps](#steps-4)
    - [Field mapping (Record360 → HubSpot trailer)](#field-mapping-record360--hubspot-trailer)
    - [The inspection note](#the-inspection-note)
    - [Logs you'll see](#logs-youll-see-3)
    - [Important](#important-1)
  - [11. How the server logs in to Record360 (the two kinds of login)](#11-how-the-server-logs-in-to-record360-the-two-kinds-of-login)
    - [How the token works](#how-the-token-works)
  - [12. HubSpot property reference](#12-hubspot-property-reference)
    - [Trailer (custom object `2-63928455`)](#trailer-custom-object-2-63928455)
    - [Contact](#contact)
  - [13. Reading the logs](#13-reading-the-logs)
    - [Status codes](#status-codes)
  - [14. Troubleshooting](#14-troubleshooting)
  - [15. Known limitations and security to-dos](#15-known-limitations-and-security-to-dos)
  - [16. How to make common changes](#16-how-to-make-common-changes)
  - [17. Updating the live server (GitHub → Render)](#17-updating-the-live-server-github--render)
    - [17.1 One-time setup on your computer](#171-one-time-setup-on-your-computer)
    - [17.2 Making and publishing a change](#172-making-and-publishing-a-change)
    - [17.3 What Render does after the push](#173-what-render-does-after-the-push)
    - [17.4 Good to know](#174-good-to-know)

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

It also works the other way round: when a driver finishes an inspection in Record360, Record360 sends a webhook to this server, and the server writes the inspection details onto the matching HubSpot trailer (Flow 5).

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
    │   ├── trailers.js          – ALL the HubSpot trailer logic (flows 1–4). The main file.
    │   ├── inspection.js        – Record360 inspection webhook (flow 5): updates the HubSpot trailer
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
| `POST /webhooks/trailers` | **HubSpot** | All trailer webhooks (flows 1–4). |
| `POST /inspection` | **Record360** | Inspection webhooks (flow 5). |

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

In `src/routes/inspection.js` near the top:

| Name | Value | Meaning |
|---|---|---|
| `TRAILER_OBJECT_TYPE_ID` | `2-63928455` | HubSpot Trailer object searched in Flow 5. |
| `INSPECTION_DATE_TIMEZONE` | `UTC` | Time zone used to work out the calendar day for `inspection_creation_time` (Flow 5). Can be changed to e.g. `America/Chicago`. |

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
| Property change | `reefer_hours` | Flow 4 |

### 4.4 Record360 webhook

Record360 support must be asked to send inspection webhooks to:

```
https://hubspot-record360-server.onrender.com/inspection
```

### 4.5 Running the server

- On Render: start command `npm start` (runs `node src/server.js`).
- On your own computer: `npm install` once, then `npm run dev` (restarts automatically when files change).
- Check it is alive: open `https://hubspot-record360-server.onrender.com/test` in a browser.
- Code changes reach the live server only after they are **pushed to GitHub** (see [section 17](#17-updating-the-live-server-github--render)).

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
   propertyName = reefer_hours                → Flow 4  (update hours in Record360)
   any other property                         → ignored

Any other subscription type                   → ignored
```

6. **The queue.** HubSpot can send two webhooks in the same second (for example "trailer created" and "contact associated"). To stop them clashing, every job goes into a single line (queue) and runs **one at a time**. If one job fails, the error is logged and the next job still runs.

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
**Code:** `handleAssociatedContactsChange` in `src/routes/trailers.js`. (Flow 3 reuses this same code.)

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

## 9. Flow 4 – Reefer hours changed → update hours in Record360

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

## 10. Flow 5 – Record360 inspection completed → update HubSpot trailer

**Trigger:** a driver finishes an inspection in Record360, and Record360 sends an `inspection.created` webhook to `POST /inspection`.
**Result:** the matching HubSpot trailer is updated with the inspection details (damage, inspector, location, department, inspection type, date), and a **note** summarising the inspection is added to the trailer's timeline.
**Code:** `src/routes/inspection.js` (`handleInspectionCreated`, `buildInspectionNote`); the note is created by `createNoteOnRecord` in `src/services/hubspot.js`.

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
    "workflow": { "name": "Trailer Inspection" },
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
7. **Add a note to the trailer.** Only if the update worked, a HubSpot note is created and attached to the trailer. It lists the same values that were written (see *The inspection note* below). If the note fails, the error is logged but the trailer update is kept.

### Field mapping (Record360 → HubSpot trailer)

| Record360 webhook field | HubSpot trailer property | Notes |
|---|---|---|
| `data.unit.reference_number` | *(used to find the trailer by `trailer_number`)* | Not written |
| `data.damage_present` | `damage_present` | Sent as `true` / `false` |
| `data.user.username` | `inspection_u` | Contact's name if found, otherwise the email (see step 5) |
| `data.location.name` | `current_location_city_st` | |
| `data.department.name` | `department__inspection` | |
| `data.workflow.name` | `inspection_type` | e.g. `Trailer Inspection` |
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
  "inspection_type": "Trailer Inspection",
  "inspection_creation_time": "2026-09-25"
}
```

### The inspection note

The note appears on the trailer's timeline, dated with the inspection time (`data.created_at`). Lines with no value are left out. Example:

```
Record360 inspection completed
Trailer number: 5366
Record360 inspection ID: 430
Inspection type: Trailer Inspection
Inspection date: 2026-09-25
Inspected at: 2026-09-25T18:14:30.273Z
Inspector: Richard Zaldivar
Damage present: No
Location: Herd Leasing - Drivers
Department: Leasing
```

To change the wording or the lines shown, edit `buildInspectionNote` in `src/routes/inspection.js`.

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
Creating note on HubSpot trailer 56690729837: <p>…</p>
Note 81234567890 added to HubSpot trailer 56690729837
```

### Important

- **Time zone:** with `UTC`, an inspection done late in the evening US time is already the next day in UTC, so the date may be one day ahead. Set `INSPECTION_DATE_TIMEZONE` to HERD's time zone (e.g. `America/Chicago`) to use the local day.
- **Search delay:** a trailer created in HubSpot only a few seconds earlier may not be found by search yet.
- The webhook body is used directly; the inspection is not re-read from Record360.
- **Repeated webhooks = repeated notes.** If Record360 sends the same inspection twice, the trailer gets two notes.

---

## 11. How the server logs in to Record360 (the two kinds of login)

Record360 has two separate APIs, and each one uses a different login:

| Used for | Login type | Where it comes from |
|---|---|---|
| Units (Flow 1 create, Flow 4 lookup/update) | API key **ID + secret** | `.env`: `RECORD_360_KEYID`, `RECORD_360_API` |
| One-time users / SMS (Flows 2 and 3) | **Token** (`Authorization: Token …`) | See below |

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

## 12. HubSpot property reference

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
| `reefer_hours` | number | webhook trigger + read | Flow 4 |
| `record_360_sms_date` | single-line text | **written** | Flows 2/3 – `sent at - <time>` whenever an SMS goes out |
| `damage_present` | checkbox (true/false) | **written** | Flow 5 |
| `inspection_u` | single-line text | **written** | Flow 5 – inspector's name (or email) |
| `current_location_city_st` | single-line text | **written** | Flow 5 – Record360 location name |
| `department__inspection` | single-line text | **written** | Flow 5 – Record360 department name |
| `inspection_type` | single-line text | **written** | Flow 5 – Record360 workflow name |
| `inspection_creation_time` | date (date only) | **written** | Flow 5 – inspection date |

### Contact

| Property | Read / written | Purpose |
|---|---|---|
| `email` | read | One-time user email |
| `phone` | read | One-time user SMS number (first choice) |
| `mobilephone` | read | SMS number if `phone` is empty |
| `firstname`, `lastname` | read | Flows 2/3: logged only. Flow 5: used as the inspector's name in `inspection_u` |
| `sms_send_via_api` | **written** (single-line text) | Log: `Yes - sent at <time>` after each successful send |

---

## 13. Reading the logs

On Render: open the service → **Logs**. Every step prints a line. Useful searches:

| Search for | Shows |
|---|---|
| `Ignoring event` | Webhooks that were received but deliberately not acted on, with the reason |
| `response (` | Every answer from Record360, with its status code |
| `Failed` | Errors |
| `skipping` | A step stopped because data was missing (no trailer number, no phone/email, etc.) |
| `sms_send_via_api set` | SMS sends that succeeded (per contact) |
| `record_360_sms_date set` | SMS sends recorded on the trailer |
| `Record360 inspection webhook received` | Inspections coming in from Record360 (Flow 5) |
| `added to HubSpot trailer` | Inspection notes created on trailers (Flow 5) |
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

## 14. Troubleshooting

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
| `Failed to set record_360_sms_date` | Property missing or not a text property | `record_360_sms_date` must exist on the trailer as single-line text |
| `No trailer found in HubSpot with trailer_number …` (Flow 5) | Record360 unit number ≠ HubSpot `trailer_number` | Make the two numbers match exactly (spaces and capitals count) |
| `… not midnight!` / `INVALID_DATE` | A date-only HubSpot property received a time | Already handled for `inspection_creation_time`; check any other date property being written |
| `Property values were not valid` (Flow 5) | A value doesn't fit the property type | Read which property is named in the error and check its type in HubSpot |
| `Failed to add inspection note to trailer …` | HubSpot refused the note (often a missing permission) | Read the status code in the error; the private app needs write access to the Trailer object (and notes) |
| Code was changed but the live server still behaves the old way | The change was not pushed to GitHub, or the Render deploy failed | `git status` / `git log origin/main`; Render → **Events** (see section 17) |
| Inspector shows an email instead of a name | No HubSpot contact with that email, or the contact has no name | Create / fix the contact in HubSpot |

---

## 15. Known limitations and security to-dos

1. **A Record360 token is written in the code** (`USER_ENDPOINT_TOKEN` in `src/services/record360.js`). If the code is on GitHub, that token is visible there. Better: leave it empty (the server logs in by itself) or move it to an environment variable.
2. **Record360 API keys were shared in chat during development.** They should be rotated (replaced) in Record360.
3. **The queue lives in memory.** If the server restarts while jobs are waiting in the queue, those jobs are lost. Running more than one copy of the server would break the "one job at a time" guarantee.
4. **Duplicate units.** If HubSpot re-sends a "trailer created" webhook, Record360 will refuse the second unit (already exists). Harmless, but it shows as an error. Record360's "upsert" endpoint could be used instead.
5. **Re-texting.** Flows 2 and 3 text **every** associated contact each time they run.
6. **Times are UTC** in `sms_send_via_api` and `record_360_sms_date`. `inspection_creation_time` uses the UTC day unless `INSPECTION_DATE_TIMEZONE` is changed.
7. **Flow 5 uses the webhook body as-is.** It doesn't re-read the inspection from Record360, and doesn't attach the PDF report or set a next-inspection due date yet.

---

## 16. How to make common changes

> Before any change: make sure your copy is up to date (`git pull`), so you start from the live code.
> After any change: commit **and push** it to GitHub (see section 17). Render then deploys it automatically; watch the logs while testing on a real trailer.

| I want to… | Where | What to change |
|---|---|---|
| Change the Record360 location for one-time users | `src/routes/trailers.js` | `R360_LOCATION_ID` |
| Read an extra trailer property in Flow 1 | `src/services/hubspot.js` | add it to `TRAILER_PROPERTIES`, then use it in `mapTrailerToUnit` |
| Read an extra contact property | `src/services/hubspot.js` | add it to `CONTACT_PROPERTIES` |
| Change what is sent to Record360 for a new unit | `src/routes/trailers.js` | `mapTrailerToUnit` |
| Temporarily stop SMS sending | `src/routes/trailers.js` | comment out (`//`) the `createOneTimeUser` call in `handleAssociatedContactsChange` |
| Change the text of the inspection note (Flow 5) | `src/routes/inspection.js` | `buildInspectionNote` |
| Change which Record360 field goes to which trailer property (Flow 5) | `src/routes/inspection.js` | `mapInspectionToTrailer` |
| Use HERD's local day for the inspection date | `src/routes/inspection.js` | `INSPECTION_DATE_TIMEZONE` (e.g. `'America/Chicago'`) |
| React to a new trailer property | `src/routes/trailers.js` | add an `else if (event.propertyName === '…')` branch in the webhook handler, and subscribe to that property in the HubSpot app |

---

## 17. Updating the live server (GitHub → Render)

The live server on Render runs the code that is in the **GitHub repository**, not the code on your computer. Render is connected to that repository and **deploys automatically** every time new commits are pushed to the `main` branch.

> **Important:** a change that is saved or committed on your computer but **not pushed** to GitHub will **not** be deployed. The live server keeps running the old code until you push.

```
 Your computer                 GitHub (repository)              Render (live server)
 ─────────────                 ───────────────────              ────────────────────
 edit files
 git add  →  git commit   ──►  git push  ──► new commit on main ──► auto-deploy: npm install → npm start → Live
```

### 17.1 One-time setup on your computer

1. Install **Git** (https://git-scm.com) and sign in to GitHub with an account that has access to the repository.
2. Download the code once:
   ```
   git clone <repository URL from GitHub>
   cd <repository folder>
   npm install
   ```
3. Create your own `.env` file with the settings from [section 4.1](#41-secret-settings-env-locally-environment-tab-on-render). It is never committed (it holds passwords); Render has its own copy under **Environment**.

### 17.2 Making and publishing a change

Run these commands in the project folder:

| Step | Command | What it does |
|---|---|---|
| 1. Get the latest code | `git pull` | Downloads changes made by anyone else, so you don't overwrite them. |
| 2. Make your change | – | Edit the files (see [section 16](#16-how-to-make-common-changes)). Test locally with `npm run dev` if you can. |
| 3. See what changed | `git status` | Lists the files you changed. Check `.env` is **not** in the list. |
| 4. Choose files to save | `git add src/routes/inspection.js` (or `git add .` for all) | Marks the changed files for the next commit. |
| 5. Commit | `git commit -m "Short description of the change"` | Saves a snapshot **on your computer only**. Nothing is live yet. |
| 6. Push | `git push origin main` | Sends the commit to GitHub. **This is what triggers the deploy.** |

### 17.3 What Render does after the push

1. Render notices the new commit on `main` (usually within seconds).
2. It runs `npm install`, then `npm start`.
3. When the new version is up, the old one is stopped and the service shows **Live**.

To check:

- Render dashboard → the service → **Events**: a new deploy with your commit message, ending in **Deploy live**. If it says **Deploy failed**, open it to read the error; the previous version keeps running.
- Render → **Logs**: the server's start-up lines, then your test webhooks.
- Open `https://hubspot-record360-server.onrender.com/test` – it should answer `ok: true`.

### 17.4 Good to know

- **Auto-deploy setting:** Render → service → **Settings** → **Build & Deploy**. *Auto-Deploy* should be **On Commit** and the *Branch* should be `main`. If auto-deploy is off, use **Manual Deploy → Deploy latest commit** after pushing.
- **Pushing to another branch** does not deploy anything; only `main` is deployed.
- **Changing a setting in Render → Environment** (e.g. a new token) does not need a commit; Render restarts the server with the new value.
- **Undoing a bad change:** in Render → **Events**, pick an earlier deploy and choose **Rollback**, or in git run `git revert <commit id>` and push again.
- A deploy restarts the server. Anything waiting in the queue at that moment is lost, so deploy when nobody is in the middle of updating trailers.

---
