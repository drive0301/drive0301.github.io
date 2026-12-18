import { assertEquals } from 'jsr:@std/assert@1';
import { createHandler, ROOM_TTL_MS } from './app.ts';

const ORIGIN = 'https://khairullah-ibrahim-khail.github.io';
const BLOB = 'A'.repeat(64);
const addr = (hostname = '203.0.113.7'): { remoteAddr: Deno.Addr } => ({
  remoteAddr: { transport: 'tcp', hostname, port: 1234 },
});

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function token(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const roomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

async function setup(now = { t: 1_800_000_000_000 }) {
  const kv = await Deno.openKv(':memory:');
  const handle = createHandler(kv, { now: () => now.t });
  const call = (method: string, path: string, body?: unknown, ip?: string, origin: string | null = ORIGIN) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (origin) headers.origin = origin;
    return handle(
      new Request(`https://rendezvous.test${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      addr(ip),
    );
  };
  return { kv, call, now };
}

Deno.test('full exchange: create, claim, respond, poll, then the room is gone', async () => {
  const { kv, call } = await setup();
  const id = roomId();
  const owner = token();
  const claimer = token();

  let res = await call('POST', '/v1/rooms', { id, invite: BLOB, owner: await sha256Hex(owner) });
  assertEquals(res.status, 201);
  assertEquals(res.headers.get('access-control-allow-origin'), ORIGIN);
  assertEquals(res.headers.get('cache-control'), 'no-store');

  res = await call('POST', `/v1/rooms/${id}/poll`, { token: owner });
  assertEquals(await res.json(), { status: 'waiting' });

  res = await call('POST', `/v1/rooms/${id}/claim`, { claimer: await sha256Hex(claimer) });
  assertEquals(await res.json(), { invite: BLOB });

  res = await call('POST', `/v1/rooms/${id}/poll`, { token: owner });
  assertEquals(await res.json(), { status: 'claimed' });

  res = await call('PUT', `/v1/rooms/${id}/response`, { token: claimer, response: 'B'.repeat(64) });
  assertEquals(res.status, 204);

  res = await call('POST', `/v1/rooms/${id}/poll`, { token: owner });
  assertEquals(await res.json(), { status: 'answered', response: 'B'.repeat(64) });

  res = await call('POST', `/v1/rooms/${id}/poll`, { token: owner });
  assertEquals(res.status, 404);
  kv.close();
});

Deno.test('a room can be claimed only once', async () => {
  const { kv, call } = await setup();
  const id = roomId();
  await call('POST', '/v1/rooms', { id, invite: BLOB, owner: await sha256Hex(token()) });
  assertEquals((await call('POST', `/v1/rooms/${id}/claim`, { claimer: await sha256Hex(token()) })).status, 200);
  const second = await call('POST', `/v1/rooms/${id}/claim`, { claimer: await sha256Hex(token()) });
  assertEquals(second.status, 409);
  assertEquals(await second.json(), { error: 'already-claimed' });
  kv.close();
});

Deno.test('ids cannot be reused while a room exists', async () => {
  const { kv, call } = await setup();
  const id = roomId();
  assertEquals((await call('POST', '/v1/rooms', { id, invite: BLOB, owner: await sha256Hex(token()) })).status, 201);
  assertEquals((await call('POST', '/v1/rooms', { id, invite: BLOB, owner: await sha256Hex(token()) })).status, 409);
  kv.close();
});

Deno.test('only the claimer may respond and only the owner may poll or delete', async () => {
  const { kv, call } = await setup();
  const id = roomId();
  const owner = token();
  await call('POST', '/v1/rooms', { id, invite: BLOB, owner: await sha256Hex(owner) });
  await call('POST', `/v1/rooms/${id}/claim`, { claimer: await sha256Hex(token()) });
  assertEquals((await call('PUT', `/v1/rooms/${id}/response`, { token: token(), response: BLOB })).status, 403);
  assertEquals((await call('POST', `/v1/rooms/${id}/poll`, { token: token() })).status, 403);
  assertEquals((await call('POST', `/v1/rooms/${id}/delete`, { token: token() })).status, 403);
  assertEquals((await call('POST', `/v1/rooms/${id}/delete`, { token: owner })).status, 204);
  assertEquals((await call('POST', `/v1/rooms/${id}/claim`, { claimer: await sha256Hex(token()) })).status, 404);
  kv.close();
});

Deno.test('rooms expire after 15 minutes', async () => {
  const { kv, call, now } = await setup();
  const id = roomId();
  await call('POST', '/v1/rooms', { id, invite: BLOB, owner: await sha256Hex(token()) });
  now.t += ROOM_TTL_MS + 1;
  assertEquals((await call('POST', `/v1/rooms/${id}/claim`, { claimer: await sha256Hex(token()) })).status, 404);
  kv.close();
});

Deno.test('rejects unknown origins, malformed input, extra fields and oversized bodies', async () => {
  const { kv, call } = await setup();
  const owner = await sha256Hex(token());
  assertEquals(
    (await call('POST', '/v1/rooms', { id: roomId(), invite: BLOB, owner }, undefined, 'https://evil.example')).status,
    403,
  );
  assertEquals((await call('POST', '/v1/rooms', { id: roomId(), invite: BLOB, owner }, undefined, null)).status, 403);
  assertEquals((await call('POST', '/v1/rooms', { id: 'xyz', invite: BLOB, owner })).status, 400);
  assertEquals((await call('POST', '/v1/rooms', { id: roomId(), invite: 'not base64!', owner })).status, 400);
  assertEquals((await call('POST', '/v1/rooms', { id: roomId(), invite: BLOB, owner, extra: 1 })).status, 400);
  assertEquals((await call('POST', '/v1/rooms', { id: roomId(), invite: 'A'.repeat(70_000), owner })).status, 413);
  assertEquals((await call('POST', '/v1/rooms', [1, 2])).status, 400);
  assertEquals((await call('GET', '/v1/rooms')).status, 405);
  assertEquals((await call('GET', '/nope')).status, 404);
  kv.close();
});

Deno.test('rate-limits guessing per client without affecting others', async () => {
  const { kv, call } = await setup();
  let limited = 0;
  for (let i = 0; i < 20; i++) {
    const res = await call(
      'POST',
      `/v1/rooms/${roomId()}/claim`,
      { claimer: await sha256Hex(token()) },
      '198.51.100.1',
    );
    if (res.status === 429) limited++;
  }
  assertEquals(limited, 5); // limit is 15 per minute
  const other = await call(
    'POST',
    `/v1/rooms/${roomId()}/claim`,
    { claimer: await sha256Hex(token()) },
    '198.51.100.2',
  );
  assertEquals(other.status, 404);
  kv.close();
});

Deno.test('stores no IP address in plain text', async () => {
  const { kv, call } = await setup();
  await call('POST', `/v1/rooms/${roomId()}/claim`, { claimer: await sha256Hex(token()) }, '192.0.2.55');
  for await (const entry of kv.list({ prefix: [] })) {
    const text = JSON.stringify(entry.key) +
      JSON.stringify(entry.value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    assertEquals(text.includes('192.0.2.55'), false);
  }
  kv.close();
});

Deno.test('preflight allows only the app origin', async () => {
  const kv = await Deno.openKv(':memory:');
  const handle = createHandler(kv);
  const ok = await handle(
    new Request('https://r.test/v1/rooms', { method: 'OPTIONS', headers: { origin: ORIGIN } }),
    addr(),
  );
  assertEquals(ok.status, 204);
  assertEquals(ok.headers.get('access-control-allow-methods'), 'GET, POST, PUT');
  const bad = await handle(
    new Request('https://r.test/v1/rooms', { method: 'OPTIONS', headers: { origin: 'https://x.test' } }),
    addr(),
  );
  assertEquals(bad.status, 403);
  kv.close();
});
