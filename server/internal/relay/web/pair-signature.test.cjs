'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const context = { Uint8Array };
// 配对页先加载 /remote-entry.js(共用工具),再加载 /pair.js;这里按同样的顺序。
vm.runInNewContext(fs.readFileSync(require.resolve('./remote-entry.js'), 'utf8'), context, { filename: 'remote-entry.js' });
vm.runInNewContext(fs.readFileSync(require.resolve('./pair.js'), 'utf8'), context, { filename: 'pair.js' });
const { derToP1363 } = context.EARemoteEntry;

async function main() {
  const vector = JSON.parse(fs.readFileSync(0, 'utf8'));
  const key = await webcrypto.subtle.importKey(
    'spki',
    Buffer.from(vector.publicKey, 'base64url'),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const signature = derToP1363(Buffer.from(vector.signature, 'base64url'));
  assert.equal(signature.length, 64, 'P-256 P-1363 signature must be 64 bytes');
  const message = Buffer.from(vector.message, 'utf8');
  assert.equal(await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, message), true);

  const tampered = Buffer.from(message);
  tampered[0] ^= 1;
  assert.equal(await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, tampered), false);

  const minimal = derToP1363(Buffer.from('3006020101020102', 'hex'));
  assert.equal(Buffer.from(minimal).toString('hex'), '0'.repeat(63) + '1' + '0'.repeat(63) + '2');
  const padded = derToP1363(Buffer.from([0x30, 0x07, 0x02, 0x02, 0x00, 0x80, 0x02, 0x01, 0x01]));
  const expectedPadded = Buffer.alloc(64);
  expectedPadded[31] = 0x80;
  expectedPadded[63] = 1;
  assert.deepEqual(Buffer.from(padded), expectedPadded);
  assert.throws(() => derToP1363(Buffer.from('3006020181020102', 'hex')));
  assert.throws(() => derToP1363(Buffer.from([0x30, 0x07, 0x02, 0x02, 0x00, 0x01, 0x02, 0x01, 0x01])));
  process.stdout.write('WebCrypto verified Go ECDSA DER signature\n');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
