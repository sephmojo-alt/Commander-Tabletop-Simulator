import { createAuthoritativeServer } from './server.js';

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
createAuthoritativeServer(PORT, { host: HOST });
console.log(`Mind Sculptor Unified Server listening on http://${HOST}:${PORT} (WebSocket + Client SPA)`);
