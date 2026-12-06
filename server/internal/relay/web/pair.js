'use strict';

// 配对页:扫码进来时载荷在 fragment 里,直接配对,不必点按钮;按钮留给手动粘贴。
// 签名验证与编解码在 /remote-entry.js(与恢复页共用)。
const E = globalThis.EARemoteEntry;

function initPairUI() {
  const status = document.getElementById('status');
  const input = document.getElementById('code');
  const button = document.getElementById('claim');
  function fragmentPayload() {
    let value = location.hash.slice(1);
    if (!value) return null;
    if (value.startsWith('code=')) value = decodeURIComponent(value.slice(5));
    try { return JSON.parse(new TextDecoder().decode(E.bytes(value))); } catch { return null; }
  }
  const fromFragment = fragmentPayload();
  if (fromFragment) {
    input.value = E.encode(new TextEncoder().encode(JSON.stringify(fromFragment)));
    history.replaceState(null, '', location.pathname);
  }
  async function claim() {
    button.disabled = true; status.textContent = '正在验证并连接…';
    try {
      let payload;
      try { payload = JSON.parse(input.value.trim()); }
      catch {
        const raw = input.value.trim();
        payload = JSON.parse(new TextDecoder().decode(E.bytes(raw)));
      }
      await E.verifyPayload(payload, location.origin, Date.now());
      const viewer = await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'}, true, ['deriveBits']);
      const jwk = await crypto.subtle.exportKey('jwk', viewer.privateKey);
      const spki = await crypto.subtle.exportKey('spki', viewer.publicKey);
      const response = await fetch('/pair/claim', {
        method:'POST', credentials:'same-origin', cache:'no-store',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({code:payload.code, eph:E.encode(spki)})
      });
      if (!response.ok) throw new Error(response.status === 410 || response.status === 409 ? '配对码已使用或过期' : '连接失败，请重新生成配对码');
      const result = await response.json();
      if (result.deviceId !== payload.deviceId || result.hostEphemeralPublicKey !== payload.eph) throw new Error('设备绑定校验失败');
      if (payload.kind === E.KEY) {
        // 钥匙的签名由 Agent 签;Agent 重启后会重签一遍(ECDSA 每次签名结果不同)。
        // 所以不逐字节比对,而是验中继送回的签名:验得过,就是这台电脑的同一把主机密钥。
        if (!await E.verifyKeyHost(payload.pub, payload.relay, payload.deviceId, result.hostEphemeralPublicKey, result.hostSignature)) {
          throw new Error('设备绑定校验失败');
        }
      } else if (result.hostSignature !== payload.sig) {
        throw new Error('设备绑定校验失败');
      }
      // 访问钥匙:码只在这里出现一次,中继核对后给手机发 HttpOnly 的「记住」凭据,手机上不留码。
      // 这里只固定设备的身份公钥(公开信息):以后重新连接时凭它验证主机公钥。
      if (payload.kind === E.KEY) E.writePin(payload.deviceId, payload.pub);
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
