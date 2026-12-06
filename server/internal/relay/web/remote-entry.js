'use strict';

// 中继入口页(配对页 /pair、恢复页 /resume)共用的工具:base64url 编解码与设备签名的验证。
// 浏览器里挂在 globalThis.EARemoteEntry;Node 的互操作测试在 vm 里按同样的顺序加载本文件。
// 这里是零框架的静态脚本(CSP:script-src 'self'),不能依赖任何打包产物。
(function (root) {
  // Go 的 ECDSA-SHA256 签名是 ASN.1 DER;WebCrypto 要定宽的 IEEE P-1363 表示(r || s,P-256 为 64 字节)。
  function derToP1363(der) {
    if (!(der instanceof Uint8Array)) der = Uint8Array.from(der || []);
    if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) {
      throw new Error('invalid ECDSA DER sequence');
    }
    let offset = 2;
    function integer() {
      if (offset + 2 > der.length || der[offset] !== 0x02) throw new Error('invalid ECDSA DER integer');
      const length = der[offset + 1];
      offset += 2;
      if (length < 1 || length > 33 || offset + length > der.length) throw new Error('invalid ECDSA DER integer length');
      let start = offset;
      offset += length;
      if ((der[start] & 0x80) !== 0) throw new Error('negative ECDSA integer');
      if (length > 1 && der[start] === 0) {
        if ((der[start + 1] & 0x80) === 0) throw new Error('non-canonical ECDSA integer');
        start++;
      }
      const value = der.subarray(start, offset);
      if (value.length > 32) throw new Error('ECDSA integer exceeds P-256 size');
      return value;
    }
    const r = integer();
    const s = integer();
    if (offset !== der.length) throw new Error('trailing ECDSA DER data');
    const raw = new Uint8Array(64);
    raw.set(r, 32 - r.length);
    raw.set(s, 64 - s.length);
    return raw;
  }

  const b64u = s => s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bytes = s => Uint8Array.from(atob(b64u(s)), c => c.charCodeAt(0));
  const encode = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  // 签名范围与 Go protocol.signedMessage 一致,字段顺序即结构体字段序。
  // 一次性二维码:7 个字段。访问钥匙:只含公开字段(码不进签名——手机以后重新连接时手里没有码,
  // 却还要凭设备的身份公钥验证主机公钥)。
  function canonicalPairing(p) {
    return JSON.stringify({v:p.v, relay:p.relay, deviceId:p.deviceId, pub:p.pub, eph:p.eph, code:p.code, exp:p.exp});
  }
  function canonicalKey(p) {
    return JSON.stringify({v:p.v, relay:p.relay, deviceId:p.deviceId, pub:p.pub, eph:p.eph, kind:'key'});
  }

  async function verifySignature(publicKey, signature, message) {
    const key = await crypto.subtle.importKey('spki', bytes(publicKey), {name:'ECDSA', namedCurve:'P-256'}, false, ['verify']);
    return crypto.subtle.verify({name:'ECDSA', hash:'SHA-256'}, key, derToP1363(bytes(signature)), new TextEncoder().encode(message));
  }

  // 验证不过、签名格式不对、公钥不对,一律算「没验过」。
  async function signatureValid(publicKey, signature, message) {
    try { return await verifySignature(publicKey, signature, message); } catch { return false; }
  }

  function payloadProblem(payload) {
    if (!payload || payload.v !== 1 || typeof payload.relay !== 'string' || typeof payload.deviceId !== 'string' ||
        typeof payload.pub !== 'string' || typeof payload.eph !== 'string' || typeof payload.sig !== 'string' ||
        typeof payload.code !== 'string') return '配对码格式无效';
    if (payload.kind !== undefined && payload.kind !== 'key') return '配对码格式无效';
    if (payload.kind !== 'key' && !Number.isSafeInteger(payload.exp)) return '配对码格式无效';
    return null;
  }

  // 校验二维码里的载荷:属于这个中继、没有过期(钥匙没有有效期)、设备签名正确。
  async function verifyPayload(payload, origin, now) {
    const problem = payloadProblem(payload);
    if (problem) throw new Error(problem);
    if (origin !== payload.relay) throw new Error('配对码不属于此中继');
    if (payload.kind !== 'key' && payload.exp * 1000 <= now) throw new Error('配对码已过期');
    const canonical = payload.kind === 'key' ? canonicalKey(payload) : canonicalPairing(payload);
    if (!await signatureValid(payload.pub, payload.sig, canonical)) throw new Error('设备签名验证失败');
  }

  // 恢复连接时手里只有第一次扫码时固定下来的设备公钥:用它验证中继送回的主机公钥,
  // 这样换了一台中继(或中继被冒充)也顶替不了电脑端。
  async function verifyKeyHost(publicKey, relay, deviceId, hostKey, signature) {
    if (typeof publicKey !== 'string' || typeof hostKey !== 'string' || typeof signature !== 'string') return false;
    return signatureValid(publicKey, signature, JSON.stringify({v:1, relay, deviceId, pub:publicKey, eph:hostKey, kind:'key'}));
  }

  // 固定下来的设备身份公钥(公开信息,可以放在 localStorage):按设备号存,一台电脑一条。
  // 设备号来自地址或二维码,不拿它当对象属性名:先验形状(protocol.DeviceID = 32 字节散列的 base64url),
  // 存取都走 Map,落盘时才变成普通的 JSON 对象。
  const PINS = 'ea-remote-pins';
  const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;
  function isDeviceId(value) {
    return typeof value === 'string' && DEVICE_ID.test(value);
  }
  function storage() {
    try { return root.localStorage; } catch { return null; }
  }
  function readPins(store) {
    const pins = new Map();
    try {
      for (const [deviceId, pin] of Object.entries(JSON.parse(store.getItem(PINS) || '{}'))) pins.set(deviceId, pin);
    } catch { /* 存储读不了或内容坏了:当作没有固定过任何设备(以后重新连接时需要重新扫码) */ }
    return pins;
  }
  function writePins(store, pins) {
    store.setItem(PINS, JSON.stringify(Object.fromEntries(pins)));
  }
  function readPin(deviceId) {
    if (!isDeviceId(deviceId)) return null;
    const store = storage();
    if (!store) return null;
    const pin = readPins(store).get(deviceId);
    return pin && typeof pin.pub === 'string' ? pin : null;
  }
  function writePin(deviceId, pub) {
    if (!isDeviceId(deviceId)) return;
    const store = storage();
    if (!store) return;
    try {
      const pins = readPins(store);
      pins.set(deviceId, { v: 1, pub });
      writePins(store, pins);
    } catch { /* 存不下:以后重新连接时需要重新扫码 */ }
  }
  function removePin(deviceId) {
    if (!isDeviceId(deviceId)) return;
    const store = storage();
    if (!store) return;
    try {
      const pins = readPins(store);
      pins.delete(deviceId);
      writePins(store, pins);
    } catch { /* ignore */ }
  }

  root.EARemoteEntry = { KEY: 'key', derToP1363, bytes, encode, canonicalPairing, canonicalKey, verifyPayload, verifyKeyHost, isDeviceId, readPin, writePin, removePin };
})(typeof globalThis !== 'undefined' ? globalThis : this);
