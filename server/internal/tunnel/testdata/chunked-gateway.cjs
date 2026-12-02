'use strict';

const http = require('node:http');

function chunked(res, parts) {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  for (const part of parts) res.write(part);
  res.end();
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST') {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/chunked') return chunked(res, ['post:', body]);
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    });
    return;
  }
  if (req.url === '/chunked') return chunked(res, ['hello', '-', 'world']);
  if (req.url === '/fixed') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 5 });
    res.end('fixed');
    return;
  }
  res.writeHead(404); res.end();
});

server.listen(0, '127.0.0.1', () => process.stdout.write(`${server.address().port}\n`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
