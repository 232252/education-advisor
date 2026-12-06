'use strict';

// 访问钥匙签名范围的互操作测试:Go 签出来的 DER 签名,恢复页用 WebCrypto 按同样的字段序验证。
// 输入(JSON,stdin):{ publicKey, relay, deviceId, hostKey, signature }
// 由 server/internal/relay/web_test.go 的 TestAccessKeySignatureWebCryptoVector 喂进来。
// Node 19+ 自带全局 WebCrypto(crypto.subtle),与浏览器同一个接口。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const context = { Uint8Array, atob, btoa, TextEncoder };
vm.runInNewContext(fs.readFileSync(require.resolve('./remote-entry.js'), 'utf8'), context, { filename: 'remote-entry.js' });
const E = context.EARemoteEntry;
// remote-entry.js 里用的是全局 crypto:把 Node 的 WebCrypto 放进去。
Object.defineProperty(context, 'crypto', { value: webcrypto, configurable: true });

async function main() {
  const vector = JSON.parse(fs.readFileSync(0, 'utf8'));
  const accepted = await E.verifyKeyHost(vector.publicKey, vector.relay, vector.deviceId, vector.hostKey, vector.signature);
  assert.equal(accepted, true, 'the key signature must verify under the key canonical form');

  // 签名范围只含公开字段:换中继、换设备号、换主机公钥都验不过。
  for (const [label, relay, deviceId, hostKey] of [
    ['relay', 'https://evil.example', vector.deviceId, vector.hostKey],
    ['deviceId', vector.relay, 'another-device', vector.hostKey],
    ['hostKey', vector.relay, vector.deviceId, vector.publicKey],
  ]) {
    const tampered = await E.verifyKeyHost(vector.publicKey, relay, deviceId, hostKey, vector.signature);
    assert.equal(tampered, false, `a different ${label} must not verify`);
  }

  // 字段序即 Go 结构体字段序:v, relay, deviceId, pub, eph, kind。
  assert.equal(
    E.canonicalKey({ v: 1, relay: vector.relay, deviceId: vector.deviceId, pub: vector.publicKey, eph: vector.hostKey, code: 'ignored', kind: 'key' }),
    JSON.stringify({ v: 1, relay: vector.relay, deviceId: vector.deviceId, pub: vector.publicKey, eph: vector.hostKey, kind: 'key' }),
  );

  // 一次性二维码的范围不变(7 个字段);钥匙载荷没有 exp 也不报过期。
  assert.equal(E.canonicalPairing({ v: 1, relay: 'https://r', deviceId: 'd', pub: 'p', eph: 'e', code: 'c', exp: 7 }), '{"v":1,"relay":"https://r","deviceId":"d","pub":"p","eph":"e","code":"c","exp":7}');
  const key = { v: 1, kind: 'key', relay: vector.relay, deviceId: vector.deviceId, pub: vector.publicKey, eph: vector.hostKey, sig: vector.signature, code: 'c' };
  const later = Date.now() + 365 * 24 * 3600 * 1000;
  await E.verifyPayload(key, vector.relay, later);
  await assert.rejects(E.verifyPayload(key, 'https://evil.example', later), /不属于此中继/);
  await assert.rejects(E.verifyPayload({ ...key, kind: undefined, exp: 1 }, vector.relay, later), /已过期/);
  await assert.rejects(E.verifyPayload({ ...key, sig: 'AA' }, vector.relay, later), /签名验证失败/);

  process.stdout.write('WebCrypto verified the Go access key signature\n');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
