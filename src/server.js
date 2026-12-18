import 'dotenv/config';
import express from 'express';
import testRouter from './routes/test.js';
import trailersRouter from './routes/trailers.js';
import inspectionRouter from './routes/inspection.js';

const app = express();
const PORT = process.env.PORT || 3000;

// Parse JSON and keep the raw body (needed later for HubSpot signature verification)
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

app.use('/test', testRouter);
app.use('/webhooks/trailers', trailersRouter);
app.use('/inspection', inspectionRouter);

// 404
app.use((req, res) => {
  res.status(404).json({ error: 'Not found', path: req.originalUrl });
});

// Error handler
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
