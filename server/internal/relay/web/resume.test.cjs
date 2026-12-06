'use strict';

// 恢复页(resume.js)的页面流程:在 vm 里配一个极简的假 DOM 把脚本真的跑起来,
// 逐个走到它的分支。输入(JSON,stdin):{ relay, deviceId, publicKey, hostKey, signature, otherHostKey }
// 由 server/internal/relay/web_test.go 的 TestResumePageFlow 用 Go 签好喂进来(签名是 DER,页面按 WebCrypto 验)。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const entrySource = fs.readFileSync(require.resolve('./remote-entry.js'), 'utf8');
const resumeSource = fs.readFileSync(require.resolve('./resume.js'), 'utf8');

// 一页恢复页:假 DOM + 可控的 fetch / 定时器 / 跳转。
function makePage(vector, { search = '', pathname = '/resume', pins = null, onLine = true } = {}) {
  const calls = { fetch: [], replace: [], timers: new Map(), listeners: {}, storageReads: 0, storageWrites: [] };
  const elements = {
    status: { textContent: '正在重新连接…' },
    retry: { hidden: true, disabled: false, addEventListener: (type, fn) => { calls.listeners[type] = fn; } },
    pair: { hidden: true },
  };
  const local = new Map(pins ? [['ea-remote-pins', JSON.stringify(pins)]] : []);
  const session = new Map();
  let timerId = 0;
  let respond = async () => ({ ok: true, status: 200, json: async () => claim(vector) });
  const context = {
    Uint8Array, atob, btoa, TextEncoder, URLSearchParams, console,
    crypto: webcrypto,
    setTimeout: (fn, ms) => { calls.timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: (id) => { calls.timers.delete(id); },
    document: { getElementById: (id) => elements[id] },
    location: { origin: vector.relay, search, pathname, replace: (url) => calls.replace.push(url) },
    navigator: { onLine },
    window: { addEventListener: (type, fn) => { calls.listeners[type] = fn; } },
    localStorage: { getItem: (k) => { calls.storageReads += 1; return local.get(k) ?? null; }, setItem: (k, v) => { calls.storageWrites.push(k); local.set(k, String(v)); } },
    sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, String(v)) },
    fetch: async (url, init) => { calls.fetch.push({ url, init }); return respond(url, init); },
  };
  vm.createContext(context);
  vm.runInContext(entrySource, context, { filename: 'remote-entry.js' });
  vm.runInContext(resumeSource, context, { filename: 'resume.js' });
  return {
    calls, elements, local, session,
    entry: vm.runInContext('EARemoteEntry', context),
    respondWith: (fn) => { respond = fn; },
  };
}

function claim(vector, over = {}) {
  return {
    deviceId: vector.deviceId, epoch: 3, devicePublicKey: vector.publicKey,
    hostEphemeralPublicKey: vector.hostKey, hostSignature: vector.signature,
    expiresAt: Math.floor(Date.now() / 1000) + 3600, iceServers: [], allowRelay: true, viaKey: true, ...over,
  };
}

// 等页面走到某个状态:脚本的每一步 await 都要过一轮事件循环。
async function settle(page, done, label) {
  for (let turn = 0; turn < 400; turn++) {
    if (done()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`page did not settle: ${label}; status=${page.elements.status.textContent}`);
}
const turns = async (count) => { for (let i = 0; i < count; i++) await new Promise((resolve) => setImmediate(resolve)); };
const pinsFor = (vector) => ({ [vector.deviceId]: { v: 1, pub: vector.publicKey } });

async function main() {
  const vector = JSON.parse(fs.readFileSync(0, 'utf8'));

  // 记住的手机打开恢复页:自动恢复,回到应用;会话写进 sessionStorage。
  {
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}`, pins: pinsFor(vector) });
    await settle(page, () => page.calls.replace.length === 1, 'auto resume');
    assert.equal(page.calls.replace[0], `/app/${vector.deviceId}/`);
    const [{ url, init }] = page.calls.fetch;
    assert.equal(url, `/app/${vector.deviceId}/resume`);
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    // 请求体只带手机自己的临时公钥:手机手里没有钥匙码,凭据在中继发的 Cookie 里
    const body = JSON.parse(init.body);
    assert.deepEqual(Object.keys(body), ['eph']);
    assert.match(body.eph, /^[A-Za-z0-9_-]{100,130}$/);
    const stored = JSON.parse(page.session.get('ea-remote-session'));
    assert.equal(stored.claim.epoch, 3);
    assert.equal(stored.claim.viaKey, true);
    assert.equal(typeof stored.viewerPrivateKey.d, 'string');
  }

  // 中继送回的主机公钥不是这台设备签的:不连。签名只盖公开字段,验不过就当没有记住过。
  for (const [label, over] of [
    ['another host key', { hostEphemeralPublicKey: vector.otherHostKey }],
    ['another device', { deviceId: 'another-device' }],
    ['a broken signature', { hostSignature: 'AA' }],
  ]) {
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}`, pins: pinsFor(vector) });
    page.respondWith(async () => ({ ok: true, status: 200, json: async () => claim(vector, over) }));
    await settle(page, () => page.elements.pair.hidden === false, label);
    assert.equal(page.calls.replace.length, 0, `${label}: must not return to the app`);
    assert.equal(page.session.size, 0, `${label}: no session may be stored`);
    assert.match(page.elements.status.textContent, /连接已失效/);
  }

  // 没固定过这台设备的公钥(用一次性二维码配对的手机):中继给的是合法应答也不连。
  for (const [label, pins] of [['never paired', null], ['pinned another device', { 'another-device': { v: 1, pub: vector.publicKey } }]]) {
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}`, pins });
    await settle(page, () => page.elements.pair.hidden === false, label);
    assert.equal(page.calls.replace.length, 0, `${label}: must not resume without a pin`);
  }

  // 电脑端断开 / 被别的设备替换:说明原因,等人点「重新连接」,不自动抢回。
  for (const [reason, text] of [['owner', '电脑端断开了这次连接。'], ['replaced', '另一台设备正在控制这台电脑。']]) {
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}&reason=${reason}`, pins: pinsFor(vector) });
    await turns(50);
    assert.equal(page.calls.fetch.length, 0, `${reason}: the page must not reconnect on its own`);
    assert.equal(page.elements.status.textContent, text);
    assert.equal(page.elements.retry.hidden, false);
    await page.calls.listeners.click();
    await settle(page, () => page.calls.replace.length === 1, `reconnect after ${reason}`);
  }

  // 另一台手机的控制通道还连着(409):只给「重试」,不排自动重试。
  {
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}`, pins: pinsFor(vector) });
    page.respondWith(async () => ({ ok: false, status: 409 }));
    await settle(page, () => page.elements.retry.hidden === false, 'busy');
    assert.equal(page.calls.fetch.length, 1);
    assert.equal(page.elements.status.textContent, '另一台设备正在控制这台电脑。');
    assert.equal(page.calls.timers.size, 0);
  }

  // 电脑离线(503):显示等待,2 秒后重试;电脑回来就接着连上。
  {
    let offline = true;
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}`, pins: pinsFor(vector) });
    page.respondWith(async () => (offline ? { ok: false, status: 503 } : { ok: true, status: 200, json: async () => claim(vector) }));
    await settle(page, () => page.calls.timers.size === 1, 'offline retry scheduled');
    assert.match(page.elements.status.textContent, /电脑不在线/);
    const [timer] = page.calls.timers.values();
    assert.equal(timer.ms, 2000);
    offline = false;
    await timer.fn();
    await settle(page, () => page.calls.replace.length === 1, 'resume after the computer is back');
    assert.equal(page.calls.fetch.length, 2);
  }

  // 钥匙作废:清掉固定的设备公钥,提示重扫,不发请求。
  {
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}&reason=key-revoked`, pins: pinsFor(vector) });
    const pinsLeft = JSON.parse(page.local.get('ea-remote-pins') || '{}');
    assert.deepEqual(Object.keys(pinsLeft), [], 'the pin must be removed');
    assert.equal(page.calls.fetch.length, 0);
    assert.match(page.elements.status.textContent, /访问钥匙已作废/);
    assert.equal(page.elements.pair.hidden, false);
  }

  // 记住的凭据无效(401):提示重扫,不重试。
  {
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}`, pins: pinsFor(vector) });
    page.respondWith(async () => ({ ok: false, status: 401 }));
    await settle(page, () => page.elements.pair.hidden === false, 'unremembered');
    assert.equal(page.calls.timers.size, 0);
    assert.match(page.elements.status.textContent, /连接已失效/);
  }

  // 设备号从路径里取:直接打开应用页回落到恢复页,照常自动恢复。
  {
    const page = makePage(vector, { pathname: `/app/${vector.deviceId}/`, pins: pinsFor(vector) });
    await settle(page, () => page.calls.replace.length === 1, 'resume from the app path');
    assert.equal(page.calls.fetch[0].url, `/app/${vector.deviceId}/resume`);
  }

  // 没有设备号(裸的 /resume):无从恢复,提示重扫,不发请求。
  {
    const page = makePage(vector, { pins: pinsFor(vector) });
    await turns(50);
    assert.equal(page.calls.fetch.length, 0);
    assert.equal(page.elements.pair.hidden, false);
  }

  // 地址里的设备号不是协议里的形状(被改过,或干脆是个属性名):当作没有设备号——不发请求、不动本地存储。
  for (const [label, options] of [
    ['a garbage id', { search: '?deviceId=not-a-device' }],
    ['a property name instead of an id', { search: '?deviceId=__proto__' }],
    ['a slash inside the id', { pathname: '/app/has%2Fslash/' }],
    ['a garbage id with key-revoked', { search: '?deviceId=constructor&reason=key-revoked', pins: pinsFor(vector) }],
  ]) {
    const page = makePage(vector, options);
    await turns(50);
    assert.equal(page.calls.fetch.length, 0, `${label}: no request may be sent`);
    assert.equal(page.calls.replace.length, 0, `${label}: must not return to the app`);
    assert.equal(page.elements.pair.hidden, false, `${label}: offer to pair again`);
    assert.equal(page.calls.storageWrites.length, 0, `${label}: localStorage must not be rewritten`);
    assert.deepEqual(JSON.parse(page.local.get('ea-remote-pins') || '{}'), options.pins ?? {}, `${label}: stored pins must be left alone`);
  }

  // 固定公钥的存取:设备号只认协议里的形状(32 字节散列的 base64url),不拿地址里的字符串当对象属性名。
  {
    const page = makePage(vector);
    const E = page.entry;
    assert.equal(E.isDeviceId(vector.deviceId), true);
    for (const bad of ['', 'device-1', '__proto__', 'constructor', 'toString', 'x'.repeat(44), `${vector.deviceId}/`, ` ${vector.deviceId}`]) {
      assert.equal(E.isDeviceId(bad), false, JSON.stringify(bad));
      E.writePin(bad, vector.publicKey);
      E.removePin(bad);
      assert.equal(E.readPin(bad), null, `${JSON.stringify(bad)}: nothing may be readable`);
    }
    // 不合法的设备号连本地存储都不碰(既不读也不写),存的当然什么都没有。
    assert.equal(page.calls.storageReads, 0, 'an invalid device id must not even read localStorage');
    assert.equal(page.calls.storageWrites.length, 0, 'an invalid device id must not write localStorage');
    assert.deepEqual(Object.keys(JSON.parse(page.local.get('ea-remote-pins') || '{}')), [], 'nothing may be stored under a property name');
    E.writePin(vector.deviceId, vector.publicKey);
    assert.deepEqual(Object.keys(JSON.parse(page.local.get('ea-remote-pins'))), [vector.deviceId]);
    assert.equal(E.readPin(vector.deviceId).pub, vector.publicKey);
    // 作废一个不合法的设备号:别的固定公钥不受影响;作废合法的才清掉那一条。
    E.removePin('constructor');
    E.removePin('');
    assert.equal(E.readPin(vector.deviceId).pub, vector.publicKey);
    E.removePin(vector.deviceId);
    assert.equal(E.readPin(vector.deviceId), null);
    assert.deepEqual(JSON.parse(page.local.get('ea-remote-pins')), {});
  }

  // 本地存储被改过(混进了属性名当键):读不出假的固定公钥,真设备的那条照常,也不污染 Object.prototype。
  {
    const crafted = JSON.parse('{"__proto__":{"v":1,"pub":"evil"},"constructor":{"v":1,"pub":"evil"}}');
    crafted[vector.deviceId] = { v: 1, pub: vector.publicKey };
    const page = makePage(vector, { pins: crafted });
    for (const name of ['__proto__', 'constructor', 'toString']) assert.equal(page.entry.readPin(name), null, name);
    assert.equal(page.entry.readPin(vector.deviceId).pub, vector.publicKey);
    assert.equal({}.pub, undefined, 'Object.prototype must stay clean');
    page.entry.removePin(vector.deviceId);
    assert.equal(page.entry.readPin(vector.deviceId), null);
    assert.equal({}.pub, undefined, 'Object.prototype must stay clean after a write');
  }

  // 存下来的那条坏了(公钥不是字符串、根本不是对象):当作没固定过。
  for (const broken of [{ v: 1, pub: 123 }, 'pub', null]) {
    const page = makePage(vector, { pins: { [vector.deviceId]: broken } });
    assert.equal(page.entry.readPin(vector.deviceId), null, JSON.stringify(broken));
  }

  // 手机没网:等「联网」事件,不空转重试。
  {
    const page = makePage(vector, { search: `?deviceId=${vector.deviceId}`, pins: pinsFor(vector), onLine: false });
    page.respondWith(async () => { throw new TypeError('Failed to fetch'); });
    await settle(page, () => typeof page.calls.listeners.online === 'function', 'waiting for the network');
    assert.match(page.elements.status.textContent, /没有网络/);
    assert.equal(page.calls.timers.size, 0);
  }

  process.stdout.write('resume page flow ok\n');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
