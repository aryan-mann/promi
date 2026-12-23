/** ALL UNRUN. Merge beside the existing target fixture, not a replacement suite. */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { VAULT_CONVERSION_FENCE } from '../src/core/chats/admission.js';
import { targetFixture, TARGET_HOST_PASSWORD as HOST, TARGET_SOURCE_PASSWORD as SOURCE,
  TARGET_DEST_PASSWORD as DEST } from './human-private-target-fixture.js';

const BASE = '/__humanprivate', LIMIT = 15_000;
function bounded<T>(promise: Promise<T>, label: string, ms = LIMIT): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: deadline`)), ms);
    promise.then(x => { clearTimeout(timer); resolve(x); }, e => { clearTimeout(timer); reject(e); });
  });
}
async function until(predicate: () => boolean, label: string) {
  const end = Date.now() + LIMIT;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error(`${label}: deadline`);
    await new Promise<void>(done => setTimeout(done, 20));
  }
}
function tree(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  function visit(path: string) {
    const stat = fs.lstatSync(path);
    if (stat.isDirectory()) for (const name of fs.readdirSync(path)) visit(join(path, name));
    else {
      if (!stat.isFile()) throw new Error('unexpected synthetic fixture leaf');
      result[path] = `${stat.ino}:${stat.mode}:${stat.nlink}:` + createHash('sha256').update(fs.readFileSync(path)).digest('hex');
    }
  }
  visit(root); return result;
}
type Reply = { status: number; headers: string; body: string; raw: string };
function parse(bytes: Buffer): Reply {
  const raw = bytes.toString('utf8'), at = raw.indexOf('\r\n\r\n');
  if (at < 0) throw new Error('incomplete raw response');
  const headers = raw.slice(0, at), status = Number(/^HTTP\/1\.1 (\d+)/.exec(headers)?.[1]);
  if (!status) throw new Error('missing raw status');
  let body = raw.slice(at + 4);
  if (/^transfer-encoding: chunked$/im.test(headers)) {
    let rest = bytes.subarray(bytes.indexOf('\r\n\r\n') + 4);
    const chunks: Buffer[] = [];
    for (;;) {
      const end = rest.indexOf('\r\n'), size = Number.parseInt(rest.subarray(0, end).toString('ascii'), 16);
      if (end < 0 || !Number.isSafeInteger(size) || size < 0) throw new Error('invalid chunk framing');
      rest = rest.subarray(end + 2);
      if (!size) break;
      if (rest.length < size + 2 || rest.subarray(size, size + 2).toString() !== '\r\n') throw new Error('truncated chunk');
      chunks.push(rest.subarray(0, size)); rest = rest.subarray(size + 2);
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  return { status, headers, body, raw };
}
async function harness() {
  // Genuine shared fixture: actual factory/claim, PasswordGate-compatible scrypt
  // verifier, real age worker ciphertext. No actual user profile is resolved.
  const pendingFixture = targetFixture();
  // A timed-out genuine fixture is not canceled by Promise.race. Preserve its
  // eventual location too; do not remove a directory while its worker is active.
  let setupTimedOut = false;
  void pendingFixture.then(f => { if (setupTimedOut) console.error(`Late fixture evidence retained: ${f.base}`); }, () => undefined);
  const f = await bounded(pendingFixture, 'synthetic fixture', 120_000).catch(error => { setupTimedOut = true; throw error; });
  const evidence = join(f.base, 'transport-evidence'); fs.mkdirSync(evidence, { mode: 0o700 });
  const audit = join(evidence, 'observer.jsonl'); fs.writeFileSync(audit, '', { mode: 0o600 });
  const baseline = Object.fromEntries([f.defaultRoot, ...f.protectedRoots,
    join(f.requested, 'private-legacy-archive')].map(root => [root, tree(root)]));
  const fixed = [f.paths.configFile, join(f.requested, 'password-verifier.json')]
    .map(path => [path, fs.readFileSync(path)] as const);
  fs.writeFileSync(join(evidence, 'before.json'), JSON.stringify({ baseline,
    fixed: fixed.map(([path, bytes]) => [path, bytes.toString('base64')]) }), { mode: 0o600 });
  const reservation = createServer();
  await bounded(new Promise<void>((done, reject) => {
    reservation.once('error', reject); reservation.listen(0, '127.0.0.1', done);
  }), 'port reservation').catch(error => {
    reservation.close(); console.error(`Setup evidence retained: ${f.base}`); throw error;
  });
  const address = reservation.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  const port = address.port;
  await bounded(new Promise<void>((done, reject) => reservation.close(e => e ? reject(e) : done())), 'port release');
  const origin = `http://127.0.0.1:${port}`, config = join(f.base, 'host-config.json');
  fs.writeFileSync(config, JSON.stringify({ root: f.requested, home: f.home, port,
    protectedRoots: f.protectedRoots, recover: false }), { mode: 0o600 });
  const child = spawn(process.execPath, ['--import', fileURLToPath(new URL('./fixtures/human-private-transport-observer.mjs', import.meta.url)),
    fileURLToPath(new URL('../../../apps/desktop/scripts/human-private-stage.mjs', import.meta.url)), config], {
    env: { HOME: f.home, TMPDIR: fs.realpathSync(tmpdir()), VITEST: 'true', PROMI_PROFILE_HOME: f.defaultRoot,
      PROMI_TEST_DEFAULT_ROOT: f.defaultRoot, PROMI_TEST_TRANSPORT_LOG: audit },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let stdout = '', stderr = '', exited = false, sequence = 0;
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done, reject) => {
    child.once('error', reject); child.once('close', (code, signal) => { exited = true; done({ code, signal }); });
  });
  // Keep rejection observed even if readiness fails first.
  void exit.catch(() => undefined);
  child.stdout!.on('data', b => { stdout += b.toString(); fs.writeFileSync(join(evidence, 'stdout'), stdout, { mode: 0o600 }); });
  child.stderr!.on('data', b => { stderr += b.toString(); fs.writeFileSync(join(evidence, 'stderr'), stderr, { mode: 0o600 }); });
  const sockets = new Set<Socket>(), jar = new Map<string, string>();
  let csrf = '';
  async function wire(method: string, path: string, headers: string[], bytes: Buffer = Buffer.alloc(0), partial = false) {
    const id = ++sequence, chunks: Buffer[] = [];
    const head = `${method} ${path} HTTP/1.1\r\n${headers.join('\r\n')}\r\nContent-Length: ${bytes.length}\r\nConnection: close\r\n\r\n`;
    const frame = Buffer.concat([Buffer.from(head), bytes]);
    fs.writeFileSync(join(evidence, `${id}.request`), frame, { mode: 0o600 });
    const socket = connect({ host: '127.0.0.1', port }); sockets.add(socket);
    socket.setTimeout(LIMIT, () => socket.destroy(new Error('raw socket deadline')));
    const closed = new Promise<Buffer>((done, reject) => {
      socket.on('data', chunk => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        chunks.push(bytes); fs.appendFileSync(join(evidence, `${id}.response`), bytes, { mode: 0o600 });
      });
      socket.once('error', reject);
      socket.once('close', () => { sockets.delete(socket); done(Buffer.concat(chunks)); });
    });
    void closed.catch(() => undefined);
    await bounded(new Promise<void>((done, reject) => { socket.once('connect', done); socket.once('error', reject); }), 'raw connect');
    const initial = partial ? Math.max(0, bytes.length - 4) : bytes.length;
    // Header-only refusals can close before a second write arrives, resetting the
    // socket instead of delivering the denial. Only split intentional partial bodies.
    if (partial) {
      socket.write(head);
      socket.write(bytes.subarray(0, initial));
    } else socket.write(frame);
    let cursor = initial;
    return { socket, closed,
      trickle: () => { if (cursor < bytes.length - 1) socket.write(bytes.subarray(cursor, ++cursor)); },
      finish: () => { socket.write(bytes.subarray(cursor)); cursor = bytes.length; },
    };
  }
  const standard = () => [`Host: 127.0.0.1:${port}`, `Origin: ${origin}`, 'Content-Type: application/json',
    `X-Promi-Private-CSRF: ${csrf}`, `Cookie: ${[...jar].map(([k, v]) => `${k}=${v}`).join('; ')}`];
  async function send(method: string, path: string, value?: unknown, headers = standard(), raw?: Buffer) {
    const w = await wire(method, path, headers, raw ?? Buffer.from(value === undefined ? '' : JSON.stringify(value)));
    const result = parse(await bounded(w.closed, 'raw response'));
    expect(result.headers.toLowerCase()).toContain('cache-control: no-store');
    for (const secret of [HOST, SOURCE, DEST, 'synthetic-raw-canary']) expect(result.raw).not.toContain(secret);
    for (const line of result.headers.split('\r\n')) if (/^set-cookie:/i.test(line)) {
      const pair = line.slice(line.indexOf(':') + 1).trim().split(';')[0]!, at = pair.indexOf('=');
      jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return result;
  }
  async function ready() {
    await until(() => { if (exited) throw new Error('launcher exited before readiness'); return stderr.includes(`${origin}${BASE}/`); }, 'launcher readiness');
    expect((await send('GET', BASE + '/')).status).toBe(200);
    csrf = jar.get('promi-humanprivate-csrf')!; expect(csrf).toMatch(/^[\w-]+$/);
  }
  async function login() {
    expect((await send('POST', BASE + '/login', { password: HOST })).status).toBe(204);
    const r = await send('GET', BASE + '/review'); expect(r.status).toBe(200);
    const review = JSON.parse(r.body);
    return { action: 'convert', review: review.id, consent: review.consent, sourcePassword: SOURCE, destinationPassword: DEST };
  }
  function invariant() {
    for (const [root, before] of Object.entries(baseline)) expect(tree(root)).toEqual(before);
    for (const [path, before] of fixed) expect(fs.readFileSync(path)).toEqual(before);
    expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
    expect(fs.existsSync(join(f.requested, VAULT_CONVERSION_FENCE))).toBe(false);
    expect(fs.readFileSync(audit, 'utf8')).not.toContain('default-io');
    expect(stdout).toBe('');
    for (const secret of [HOST, SOURCE, DEST, 'synthetic-raw-canary']) expect(stderr).not.toContain(secret);
  }
  async function cleanup(passed: boolean) {
    let clean = false;
    try {
      for (const socket of sockets) socket.destroy();
      if (!exited) child.kill('SIGTERM');
      try { await bounded(exit, 'own launcher teardown', 5000); }
      catch (error) {
        if (!exited) child.kill('SIGKILL');
        await bounded(exit, 'own launcher kill', 5000); throw error;
      }
      clean = true;
    } finally {
      if (passed && clean) f.dispose();
      else console.error(`UNRUN proposal failure evidence retained: ${f.base}`);
    }
  }
  return { f, child, exit, ready, send, wire, standard, login, invariant, cleanup, audit, evidence };
}
async function run(body: (h: Awaited<ReturnType<typeof harness>>) => Promise<void>) {
  const h = await harness(); let passed = false;
  try { await h.ready(); await body(h); h.invariant(); passed = true; }
  catch (error) {
    fs.writeFileSync(join(h.evidence, 'assertion-error.txt'), error instanceof Error ? error.stack ?? error.message : String(error), { mode: 0o600 });
    throw error;
  } finally {
    try { await h.cleanup(passed); }
    catch (error) {
      fs.writeFileSync(join(h.evidence, 'cleanup-error.txt'), String(error), { mode: 0o600 }); throw error;
    }
  }
}

it.each(['Host', 'Origin', 'Content-Type', 'X-Promi-Private-CSRF', 'cookie-name', 'cookie-lines', 'session'])(
  'raw duplicate %s is denied (no normalized-header false assurance)', async kind => run(async h => {
    if (kind === 'session') await h.login();
    let headers = h.standard();
    if (kind === 'cookie-name' || kind === 'cookie-lines' || kind === 'session') {
      const name = kind === 'session' ? 'promi-humanprivate-session' : 'promi-humanprivate-csrf';
      const cookie = headers.find(x => x.startsWith('Cookie:'))!;
      const value = new RegExp(`${name}=([^; ]+)`).exec(cookie)![1];
      headers = headers.map(x => x === cookie && kind !== 'cookie-lines' ? `${x}; ${name}=${value}` : x);
      if (kind === 'cookie-lines') headers.push(`Cookie: ${name}=${value}`);
    } else headers.push(headers.find(x => x.startsWith(kind + ':'))!);
    const r = await h.send(kind === 'session' ? 'GET' : 'POST', BASE + (kind === 'session' ? '/review' : '/login'),
      kind === 'session' ? undefined : { password: HOST }, headers);
    // Intentional red regression where Node silently discards duplicate Host/CT.
    expect(r.status).toBe(kind === 'Content-Type' ? 400 : kind === 'session' ? 401 : 403);
    expect(r.headers.toLowerCase()).not.toContain('set-cookie: promi-humanprivate-session=');
  }), 300_000);

it.each(['fatal-utf8', 'oversize', 'disconnect'])(
  'raw %s body cannot authenticate, publish or reflect submitted data', async kind => run(async h => {
    if (kind === 'disconnect') {
      const w = await h.wire('POST', BASE + '/login', h.standard(), Buffer.from(JSON.stringify({ password: HOST })), true);
      await until(() => fs.readFileSync(h.audit, 'utf8').includes('body-data'), 'partial body observed');
      w.socket.destroy(); await bounded(w.closed, 'disconnected body');
      expect((await h.send('GET', BASE + '/review')).status).toBe(401);
    } else {
      // Invalid UTF8 *inside a syntactically otherwise valid JSON string*. A
      // replacement decoder would produce a valid schema and 401, not 400.
      const bytes = kind === 'fatal-utf8'
        ? Buffer.concat([Buffer.from('{"password":"'), Buffer.from([0xc3, 0x28]), Buffer.from('"}')])
        : Buffer.from(JSON.stringify({ password: HOST }) + ' '.repeat(8193));
      if (kind === 'fatal-utf8') {
        expect((await h.send('POST', BASE + '/login', undefined, h.standard(), bytes)).status).toBe(400);
      } else {
        const w = await h.wire('POST', BASE + '/login', h.standard(), bytes);
        const response = await bounded(w.closed, 'oversize rejection');
        // Async-iterator overflow can destroy the transport before reply().
        // If a handler response is delivered it must still be fixed/no-store.
        if (response.length) {
          const r = parse(response); expect(r.status).toBe(400);
          expect(r.headers.toLowerCase()).toContain('cache-control: no-store');
          expect(r.raw).not.toContain(HOST);
        }
        expect((await h.send('GET', BASE + '/review')).status).toBe(401);
      }
    }
    expect((await h.send('POST', BASE + '/login', { password: HOST })).status).toBe(204);
  }), 300_000);

it('Node parser rejection is bounded and recorded separately from handler no-store', async () => run(async h => {
  // wire adds another Content-Length: 0. Node rejects duplicates before handle.
  const w = await h.wire('POST', BASE + '/login', [...h.standard(), 'Content-Length: 0']);
  const r = parse(await bounded(w.closed, 'Node protocol rejection'));
  expect(r.status).toBe(400);
  for (const secret of [HOST, SOURCE, DEST]) expect(r.raw).not.toContain(secret);
  // Deliberately no cache-control assertion: current Node protocol errors are
  // a separately documented limit, not handler responses.
  expect((await h.send('GET', BASE + '/review')).status).toBe(401);
}), 300_000);

it.each(['cancel', 'SIGTERM', 'SIGINT', 'expiry'] as const)(
  '%s closes claim/listener despite an active trickled conversion body; late body cannot publish', async kind => run(async h => {
    const action = await h.login();
    const w = await h.wire('POST', BASE + '/convert', h.standard(), Buffer.from(JSON.stringify(action)), true);
    await until(() => fs.readFileSync(h.audit, 'utf8').includes('"path":"/__humanprivate/convert"'), 'conversion body reader observed');
    for (let i = 0; i < 3; i++) { w.trickle(); await new Promise<void>(done => setTimeout(done, 25)); }
    if (kind === 'cancel') expect((await h.send('POST', BASE + '/cancel', {})).status).toBe(200);
    else if (kind === 'expiry') {
      await bounded(new Promise<void>((done, reject) => h.child.send('deliver-expiry', e => e ? reject(e) : done())), 'expiry IPC');
      await until(() => fs.readFileSync(h.audit, 'utf8').includes('expiry-delivered'), 'expiry delivery');
    } else h.child.kill(kind);
    await until(() => !fs.existsSync(h.f.paths.coreLockDir), 'claim release with body reader');
    // Refusal is a real raw connect attempt, not a server-close callback check.
    await expect(h.send('GET', BASE + '/')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    h.invariant();
    // Known current limit: the already accepted body socket can remain alive.
    // Complete it AFTER claim release; never require whenClosed == worker exit.
    w.finish();
    const late = await bounded(w.closed, 'late body denied or transport closed');
    if (late.length) {
      const r = parse(late); expect(r.status).toBe(409);
      expect(r.headers.toLowerCase()).toContain('cache-control: no-store');
      for (const secret of [HOST, SOURCE, DEST]) expect(r.raw).not.toContain(secret);
    }
    expect(await bounded(h.exit, 'launcher exit after body completion')).toEqual({ code: 0, signal: null });
    expect(fs.existsSync(h.f.paths.coreLockDir)).toBe(false);
    h.invariant();
  }), 300_000);
