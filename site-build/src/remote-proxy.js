function isRemotePath(pathname) {
  return pathname === '/pair' || pathname.startsWith('/pair/') || pathname.startsWith('/app/');
}

function relayOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!isRemotePath(url.pathname)) {
      return env.ASSETS.fetch(request);
    }

    const origin = relayOrigin(env.REMOTE_RELAY_ORIGIN);
    if (!origin || origin === url.origin) {
      return new Response('Remote relay is not configured', {
        status: 503,
        headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const upstream = new URL(url);
    upstream.protocol = 'https:';
    upstream.host = new URL(origin).host;
    return fetch(new Request(upstream, request), { redirect: 'manual' });
  },
};
