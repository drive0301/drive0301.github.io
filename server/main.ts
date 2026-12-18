import { createHandler, DEFAULT_ALLOWED_ORIGINS } from './app.ts';

// On Deno Deploy, Deno.openKv() opens the KV database assigned to the app.
// Locally it uses a file in Deno's cache directory.
// KV_PATH=":memory:" gives a throwaway database for tests.
const kv = await Deno.openKv(Deno.env.get('KV_PATH') || undefined);

// ALLOWED_ORIGINS (comma-separated) overrides the default list, e.g. for a custom domain.
const configured = Deno.env.get('ALLOWED_ORIGINS');
const allowedOrigins = configured
  ? configured.split(',').map((o) => o.trim()).filter(Boolean)
  : DEFAULT_ALLOWED_ORIGINS;

// Deno Deploy chooses the port itself; locally Deno.serve defaults to 8000 unless PORT is set.
const port = Deno.env.get('PORT');

// No request logging: the server keeps no record of who connected.
Deno.serve(
  port ? { port: Number(port), onListen: () => {} } : { onListen: () => {} },
  createHandler(kv, { allowedOrigins }),
);
