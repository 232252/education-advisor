'use strict';

// Go's ECDSA-SHA256 signatures are ASN.1 DER, while WebCrypto expects the
// fixed-width IEEE P-1363 representation r || s (64 bytes for P-256).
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

// Node uses this export for the WebCrypto interoperability test. Browsers keep
// the function in this script's scope and do not need a module loader.
if (typeof module !== 'undefined' && module.exports) module.exports = { derToP1363 };

function initPairUI() {
  const status = document.getElementById('status');
  const input = document.getElementById('code');
  const button = document.getElementById('claim');
  const b64u = s => s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bytes = s => Uint8Array.from(atob(b64u(s)), c => c.charCodeAt(0));
  const encode = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const canonical = p => JSON.stringify({v:p.v,relay:p.relay,deviceId:p.deviceId,pub:p.pub,eph:p.eph,code:p.code,exp:p.exp});
  function fragmentPayload() {
    let value = location.hash.slice(1);
    if (!value) return null;
    if (value.startsWith('code=')) value = decodeURIComponent(value.slice(5));
    try { return JSON.parse(new TextDecoder().decode(bytes(value))); } catch { return null; }
  }
  const fromFragment = fragmentPayload();
  if (fromFragment) {
    input.value = encode(new TextEncoder().encode(JSON.stringify(fromFragment)));
    history.replaceState(null, '', location.pathname);
  }
  async function verify(payload) {
    if (payload.v !== 1 || typeof payload.relay !== 'string' || typeof payload.deviceId !== 'string' ||
        typeof payload.pub !== 'string' || typeof payload.eph !== 'string' || typeof payload.sig !== 'string' ||
        typeof payload.code !== 'string' || !Number.isSafeInteger(payload.exp)) throw new Error('配对码格式无效');
    if (location.origin !== payload.relay) throw new Error('配对码不属于此中继');
    if (payload.exp * 1000 <= Date.now()) throw new Error('配对码已过期');
    const key = await crypto.subtle.importKey('spki', bytes(payload.pub), {name:'ECDSA',namedCurve:'P-256'}, false, ['verify']);
    const signature = derToP1363(bytes(payload.sig));
    if (!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'}, key, signature, new TextEncoder().encode(canonical(payload)))) {
      throw new Error('设备签名验证失败');
    }
  }
  async function claim() {
    button.disabled = true; status.textContent = '正在验证并连接…';
    try {
      let payload;
      try { payload = JSON.parse(input.value.trim()); }
      catch {
        const raw = input.value.trim();
        payload = JSON.parse(new TextDecoder().decode(bytes(raw)));
      }
      await verify(payload);
      const viewer = await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'}, true, ['deriveBits']);
      const jwk = await crypto.subtle.exportKey('jwk', viewer.privateKey);
      const spki = await crypto.subtle.exportKey('spki', viewer.publicKey);
      const response = await fetch('/pair/claim', {
        method:'POST', credentials:'same-origin', cache:'no-store',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({code:payload.code, eph:encode(spki)})
      });
      if (!response.ok) throw new Error(response.status === 410 || response.status === 409 ? '配对码已使用或过期' : '连接失败，请重新生成配对码');
      const result = await response.json();
      if (result.deviceId !== payload.deviceId || result.hostEphemeralPublicKey !== payload.eph || result.hostSignature !== payload.sig) throw new Error('设备绑定校验失败');
      sessionStorage.setItem('ea-remote-session', JSON.stringify({claim:result,viewerPrivateKey:jwk}));
      input.value = ''; history.replaceState(null, '', location.pathname);
      location.assign(`/app/${encodeURIComponent(result.deviceId)}/`);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '连接失败';
      button.disabled = false;
    }
  }
  button.addEventListener('click', claim, {once:false});
  input.addEventListener('input', () => { button.disabled = false; });
  // 扫码进入时载荷在 fragment 里:直接配对,不必再点「安全连接」。按钮留给手动粘贴。
  if (fromFragment) void claim();
}

if (typeof document !== 'undefined') initPairUI();
