// A minimal NIP-01 relay for the end-to-end tests, so they never touch the
// public meeting points. It checks each event's id and signature, forwards
// events to matching subscriptions, keeps them for late subscribers (as real
// relays do), and exposes what it saw at GET /log so tests can check that
// nothing readable passed through it.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.RELAY_PORT ?? 4180);
const events = [];
const rejected = [];
const subs = new Map(); // socket -> Map(subId -> filter)

const hex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));

function valid(e) {
  if (!e || typeof e !== 'object') return 'not an object';
  const serial = JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]);
  const id = createHash('sha256').update(serial).digest('hex');
  if (id !== e.id) return 'bad id';
  try {
    if (!schnorr.verify(hex(e.sig), hex(e.id), hex(e.pubkey))) return 'bad signature';
  } catch {
    return 'bad signature';
  }
  return null;
}

function matches(filter, e) {
  if (filter.kinds && !filter.kinds.includes(e.kind)) return false;
  if (filter.since && e.created_at < filter.since) return false;
  const want = filter['#x'];
  if (want && !e.tags.some((t) => t[0] === 'x' && want.includes(t[1]))) return false;
  return true;
}

const http = createServer((req, res) => {
  if (req.url === '/log') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ events, rejected }));
  } else if (req.url === '/reset') {
    events.length = 0;
    rejected.length = 0;
    res.end('ok');
  } else {
    res.end('test relay');
  }
});

const wss = new WebSocketServer({ server: http });
wss.on('connection', (ws) => {
  subs.set(ws, new Map());
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    const [type, ...rest] = msg;
    if (type === 'EVENT') {
      const e = rest[0];
      const problem = valid(e);
      if (problem) {
        rejected.push(problem);
        ws.send(JSON.stringify(['OK', e?.id ?? '', false, `invalid: ${problem}`]));
        return;
      }
      events.push(e);
      ws.send(JSON.stringify(['OK', e.id, true, '']));
      for (const [socket, map] of subs) {
        for (const [id, filter] of map) if (matches(filter, e)) socket.send(JSON.stringify(['EVENT', id, e]));
      }
    } else if (type === 'REQ') {
      const [id, filter] = rest;
      subs.get(ws).set(id, filter);
      for (const e of events) if (matches(filter, e)) ws.send(JSON.stringify(['EVENT', id, e]));
      ws.send(JSON.stringify(['EOSE', id]));
    } else if (type === 'CLOSE') {
      subs.get(ws).delete(rest[0]);
    }
  });
  ws.on('close', () => subs.delete(ws));
});

http.listen(PORT, '127.0.0.1', () => console.log(`test relay on ws://127.0.0.1:${PORT}`));
