'use strict';

// 恢复页:连接断开后手机落在这里。凭中继发的「记住这台手机」凭据(HttpOnly Cookie,页面脚本读不到)
// 重新建立会话,再回到应用。用临时二维码配对过的手机没有这枚凭据,只能重新扫码。
//
// 两种进入方式:
//   - 应用内的连接被中继明确关闭后跳到 /resume?deviceId=…&reason=…;
//   - 没带有效会话就打开 /app/<deviceId>/…:中继把页面导航回落到本页,设备号从路径里取。
//
// 恢复不抢座:另一台手机的控制通道还连着时中继回 409,这里只给「重试」按钮,不自动重连。
const E = globalThis.EARemoteEntry;

function initResumeUI() {
  const status = document.getElementById('status');
  const retry = document.getElementById('retry');
  const pair = document.getElementById('pair');
  const params = new URLSearchParams(location.search);
  const fromPath = /^\/app\/([^/]+)\/?/.exec(location.pathname);
  let deviceId = params.get('deviceId') || (fromPath ? fromPath[1] : '');
  try { deviceId = decodeURIComponent(deviceId); } catch { deviceId = ''; }
  // 设备号来自地址:不是协议里的形状(被改过,或干脆是个属性名)就当作没有——不拿它发请求,也不拿它动本地存储。
  if (!E.isDeviceId(deviceId)) deviceId = '';
  const reason = params.get('reason') || '';
  const RETRY_MIN_MS = 2000;
  const RETRY_MAX_MS = 15000;

  // 需要人点的两种:电脑端主动断开、被别的设备替换。其余情况自动重连。
  const MANUAL = new Set(['owner', 'replaced']);
  const TEXT = {
    'key-revoked': '访问钥匙已作废，请用电脑端重新生成后扫码。',
    'owner': '电脑端断开了这次连接。',
    'replaced': '另一台设备正在控制这台电脑。',
    busy: '另一台设备正在控制这台电脑。',
    'device-offline': '电脑不在线（或没有开启远程访问），正在等待…',
    'no-network': '手机当前没有网络，联网后自动继续…',
    retrying: '暂时连不上中继，正在重试…',
    connecting: '正在重新连接…',
    unremembered: '连接已失效。请重新扫描电脑端上的二维码。',
  };

  let failures = 0;
  let running = false;
  let timer = 0;

  function show(text, { retryButton = false, pairLink = false } = {}) {
    status.textContent = text;
    retry.hidden = !retryButton;
    pair.hidden = !pairLink;
  }

  function schedule(text) {
    show(text);
    if (navigator.onLine === false) {
      window.addEventListener('online', connect, { once: true });
      return;
    }
    const delay = Math.min(RETRY_MIN_MS * 2 ** failures, RETRY_MAX_MS);
    failures += 1;
    if (timer) clearTimeout(timer);
    timer = setTimeout(connect, delay);
  }

  async function connect() {
    if (running) return;
    if (!deviceId) {
      show(TEXT.unremembered, { pairLink: true });
      return;
    }
    running = true;
    retry.disabled = true;
    show(TEXT.connecting);
    let response;
    try {
      const viewer = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const jwk = await crypto.subtle.exportKey('jwk', viewer.privateKey);
      const spki = await crypto.subtle.exportKey('spki', viewer.publicKey);
      try {
        response = await fetch(`/app/${encodeURIComponent(deviceId)}/resume`, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ eph: E.encode(spki) }),
        });
      } catch {
        schedule(TEXT['no-network']);
        return;
      }
      if (response.ok) {
        const claim = await response.json();
        // 固定下来的设备公钥验证中继送回的主机公钥:没有它,或验不过,都不连(宁可贵一次重扫)。
        const pin = E.readPin(deviceId);
        if (!pin || claim.deviceId !== deviceId || !await E.verifyKeyHost(pin.pub, location.origin, deviceId, claim.hostEphemeralPublicKey, claim.hostSignature)) {
          show(TEXT.unremembered, { pairLink: true });
          return;
        }
        sessionStorage.setItem('ea-remote-session', JSON.stringify({ claim, viewerPrivateKey: jwk }));
        location.replace(`/app/${encodeURIComponent(deviceId)}/`);
        return;
      }
      failures = 0;
      if (response.status === 401 || response.status === 404) {
        // 401:没有有效的「记住」凭据——这台手机没用访问钥匙配对过,或钥匙已作废。
        // 404:中继上没有这台设备(设备号不对,或中继换了数据目录)。
        show(TEXT.unremembered, { pairLink: true });
      } else if (response.status === 409) {
        show(TEXT.busy, { retryButton: true });
      } else if (response.status === 503) {
        schedule(TEXT['device-offline']);
      } else {
        schedule(TEXT.retrying);
      }
    } catch {
      show(TEXT.unremembered, { pairLink: true });
    } finally {
      running = false;
      retry.disabled = false;
    }
  }

  retry.addEventListener('click', connect, { once: false });
  if (reason === 'key-revoked') {
    E.removePin(deviceId);
    show(TEXT['key-revoked'], { pairLink: true });
  } else if (MANUAL.has(reason)) {
    show(TEXT[reason], { retryButton: true });
  } else if (!deviceId) {
    show(TEXT.unremembered, { pairLink: true });
  } else {
    void connect();
  }
}

if (typeof document !== 'undefined') initResumeUI();
