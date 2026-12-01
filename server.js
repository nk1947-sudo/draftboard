import { createApp } from './src/app.js';
import { openDb } from './src/db.js';

const port = process.env.PORT || 3000;
createApp(openDb()).listen(port, () => console.log(`Draftboard running at http://localhost:${port}`));
