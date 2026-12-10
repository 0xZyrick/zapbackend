import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Bot, BotError } from './bot';

const MAX_BODY = 4096;

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BODY) { reject(new BotError(413, 'too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(typeof v === 'object' && v && !Array.isArray(v) ? v : {}); } catch { reject(new BotError(400, 'bad_json')); } });
    req.on('error', reject);
  });
}

/**
 * HTTP JSON front for the Bot. Every message is a client request with a reply, so plain HTTP is enough.
 * Request bodies carry hashes, then reveals; they are never logged (only method, path, status and match id).
 */
export function createBotServer(bot: Bot, o: { allowedOrigin?: string; log?: (line: string) => void } = {}): Server {
  const log = o.log ?? (() => {});
  const cors = { 'access-control-allow-origin': o.allowedOrigin ?? '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': 'content-type' };
  const send = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json', ...cors }); res.end(JSON.stringify(body)); };

  return createServer(async (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    let matchId = '-';
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return void res.end(); }
      if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true });
      if (req.method === 'GET' && path === '/key') return send(res, 200, { botKey: '0x' + bot.botKey.toString(16) });
      if (req.method !== 'POST') throw new BotError(404, 'not_found');
      const body = await readJson(req);
      if (typeof body.matchId === 'string') matchId = body.matchId.slice(0, 24);
      let out: unknown;
      if (path === '/match') out = await bot.openMatch(body);
      else if (path === '/commit') out = bot.commit(body);
      else if (path === '/reveal') out = bot.reveal(body);
      else throw new BotError(404, 'not_found');
      send(res, 200, out); log(`${req.method} ${path} match=${matchId} 200`);
    } catch (e) {
      const err = e instanceof BotError ? e : new BotError(500, 'internal');
      if (!(e instanceof BotError)) log(`internal error on ${path}: ${(e as Error).message}`);
      send(res, err.status, { error: err.code, message: err.message }); log(`${req.method} ${path} match=${matchId} ${err.status} ${err.code}`);
    }
  });
}
