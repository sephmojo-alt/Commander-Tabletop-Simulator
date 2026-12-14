import { createAuthoritativeServer } from './server.js';

const PORT = Number(process.env.PORT) || 8787;
createAuthoritativeServer(PORT);
console.log(`Better XMage Authoritative WebSocket Server listening on ws://127.0.0.1:${PORT}`);
