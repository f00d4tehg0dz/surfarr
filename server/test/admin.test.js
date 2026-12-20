'use strict';

// Who may change things: the local network, or whoever holds ADMIN_TOKEN.

const test = require('node:test');
const assert = require('node:assert/strict');

const FILE = require.resolve('../src/middleware/requireAdmin');
function load(env = {}) {
  for (const k of ['ADMIN_TOKEN', 'PLUGIN_ADMIN_KEY', 'TRUST_PROXY']) delete process.env[k];
  Object.assign(process.env, env);
  delete require.cache[FILE];
  return require('../src/middleware/requireAdmin');
}
function ask(mw, { method = 'POST', path = '/settings', ip = '127.0.0.1', headers = {} } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method, path, ip, headers: lower, get: (h) => lower[h.toLowerCase()] };
  const out = { passed: false, status: 200, body: null };
  const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  mw(req, res, () => { out.passed = true; });
  return out;
}

test('which addresses count as the local network', () => {
  const { isLocalAddress } = load();
  const local = ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.50.223', '::ffff:192.168.1.20',
    '169.254.10.10', '100.64.0.1', '100.127.255.255', 'fd12:3456::1', 'FC00::1', 'fe80::1%eth0', 'localhost'];
  const remote = ['8.8.8.8', '203.0.113.9', '172.15.255.255', '172.32.0.1', '192.169.0.1', '100.63.255.255', '100.128.0.1', '11.0.0.1', '2001:db8::1', '::ffff:8.8.8.8',
    'fec0::1', '', null, undefined, 'not-an-ip', '1270.0.0.1'];
  for (const ip of local) assert.equal(isLocalAddress(ip), true, String(ip));
  for (const ip of remote) assert.equal(isLocalAddress(ip), false, String(ip));
});

test('without a token: the local network may change things, the internet may not', () => {
  const { requireAdmin, adminTokenConfigured } = load();
  assert.equal(adminTokenConfigured, false);
  assert.equal(ask(requireAdmin, { ip: '192.168.1.20' }).passed, true);
  const far = ask(requireAdmin, { ip: '203.0.113.9' });
  assert.equal(far.passed, false);
  assert.equal(far.status, 403);
  assert.equal(far.body.code, 'NOT_LOCAL');
});

test('without a token: a request through a reverse proxy is refused, because it would look local', () => {
  const { requireAdmin } = load();
  for (const headers of [{ 'X-Forwarded-For': '203.0.113.9' }, { Forwarded: 'for=203.0.113.9' }, { 'X-Real-IP': '203.0.113.9' }]) {
    const r = ask(requireAdmin, { ip: '127.0.0.1', headers });
    assert.equal(r.passed, false, JSON.stringify(headers));
    assert.equal(r.body.code, 'PROXY_UNTRUSTED');
  }
  // TRUST_PROXY says the proxy's word for the client address can be believed
  const trusting = load({ TRUST_PROXY: '1' }).requireAdmin;
  assert.equal(ask(trusting, { ip: '192.168.1.20', headers: { 'X-Forwarded-For': '192.168.1.20' } }).passed, true);
  assert.equal(ask(trusting, { ip: '203.0.113.9', headers: { 'X-Forwarded-For': '203.0.113.9' } }).body.code, 'NOT_LOCAL');
  for (const off of ['0', 'false']) {
    assert.equal(ask(load({ TRUST_PROXY: off }).requireAdmin, { headers: { 'X-Forwarded-For': '10.0.0.1' } }).body.code, 'PROXY_UNTRUSTED', off);
  }
});

test('with a token: the token is what counts, wherever the request comes from', () => {
  const { requireAdmin, adminTokenConfigured } = load({ ADMIN_TOKEN: 'correct-horse-battery' });
  assert.equal(adminTokenConfigured, true);
  assert.equal(ask(requireAdmin, { ip: '203.0.113.9', headers: { 'X-Admin-Key': 'correct-horse-battery' } }).passed, true);
  assert.equal(ask(requireAdmin, { ip: '203.0.113.9', headers: { Authorization: 'Bearer correct-horse-battery' } }).passed, true);
  assert.equal(ask(requireAdmin, { ip: '203.0.113.9', headers: { Authorization: 'bearer   correct-horse-battery' } }).passed, true);
  for (const headers of [{}, { 'X-Admin-Key': 'wrong' }, { 'X-Admin-Key': 'correct-horse-batter' }, { 'X-Admin-Key': 'correct-horse-battery ' }, { Authorization: 'Basic correct-horse-battery' }]) {
    const r = ask(requireAdmin, { ip: '127.0.0.1', headers });
    assert.equal(r.passed, false, JSON.stringify(headers));
    assert.equal(r.status, 401);
    assert.equal(r.body.code, 'ADMIN_KEY', 'being on the local network is not enough once a token is set');
  }
  // The older name for the same thing
  const alias = load({ PLUGIN_ADMIN_KEY: 'older-name-same-thing' }).requireAdmin;
  assert.equal(ask(alias, { ip: '203.0.113.9', headers: { 'X-Admin-Key': 'older-name-same-thing' } }).passed, true);
});

test('on /api: reading is open, changing is guarded, and the debug tools are guarded even to read', () => {
  const { guardApi } = load();
  const far = { ip: '203.0.113.9' };
  for (const method of ['GET', 'HEAD', 'OPTIONS']) assert.equal(ask(guardApi, { ...far, method, path: '/channels' }).passed, true, method);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(ask(guardApi, { ...far, method, path: '/channels/x' }).passed, false, method);
  assert.equal(ask(guardApi, { ...far, method: 'GET', path: '/debug/db' }).passed, false);
  assert.equal(ask(guardApi, { ...far, method: 'GET', path: '/debug' }).passed, false);
  assert.equal(ask(guardApi, { ip: '10.0.0.2', method: 'GET', path: '/debug/db' }).passed, true);
  assert.equal(ask(guardApi, { ip: '10.0.0.2', method: 'DELETE', path: '/reports/x' }).passed, true);
});
