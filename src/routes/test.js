import { Router } from 'express';

const router = Router();

// GET /test - quick check that the server is reachable
router.get('/', (_req, res) => {
  res.json({ ok: true, message: 'Test route is up', timestamp: new Date().toISOString() });
});

// POST /test - receives HubSpot webhook payloads and logs them
router.post('/', (req, res) => {
  const events = Array.isArray(req.body) ? req.body : [req.body];

  console.log('--- Webhook received on /test ---');
  console.log('Time:', new Date().toISOString());
  console.log('Signature v3:', req.get('X-HubSpot-Signature-v3') || '(none)');
  console.log('Request timestamp:', req.get('X-HubSpot-Request-Timestamp') || '(none)');
  console.log('Events:', events.length);
  console.log(JSON.stringify(req.body, null, 2));

  res.status(200).json({ received: true, count: events.length });
});

export default router;
