import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/remote-proxy.js';

function env(origin = 'https://relay.example.com') {
  return { REMOTE_RELAY_ORIGIN: origin, ASSETS: { fetch: async () => new Response('asset') } };
}

test('static website paths stay on the assets binding', async () => {
  const response = await worker.fetch(new Request('https://eea.example.com/download.html'), env());
  assert.equal(await response.text(), 'asset');
});

test('remote paths proxy method, body, query and upgrade headers', async () => {
  const original = globalThis.fetch;
  let captured;
  globalThis.fetch = async (request) => {
    captured = request;
    return new Response('relay');
  };
  try {
    const request = new Request('https://eea.example.com/app/device/ws?epoch=2', {
      method: 'POST',
      body: 'payload',
      headers: { Upgrade: 'websocket', Connection: 'Upgrade', 'Content-Type': 'text/plain' },
    });
    const response = await worker.fetch(request, env());
    assert.equal(await response.text(), 'relay');
    assert.equal(captured.url, 'https://relay.example.com/app/device/ws?epoch=2');
    assert.equal(captured.method, 'POST');
    assert.equal(await captured.text(), 'payload');
    assert.equal(captured.headers.get('Upgrade'), 'websocket');
  } finally {
    globalThis.fetch = original;
  }
});

test('missing or looping relay configuration fails closed', async () => {
  for (const origin of ['', 'http://relay.example.com', 'https://eea.example.com', 'not a url']) {
    const response = await worker.fetch(new Request('https://eea.example.com/pair'), env(origin));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
});
