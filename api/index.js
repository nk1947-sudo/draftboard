// Vercel serverless entry point. The same Express app as server.js, exported instead of listening.
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

export default createApp(openDb());
