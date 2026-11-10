// A tiny "client website" with known problems, for the end-to-end tests to audit.
import { createServer } from 'node:http';

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sunrise Dental Clinic | Family Dentist</title>
<script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script>
</head><body><h1>Sunrise Dental Clinic</h1><a href="tel:+911234567890">Call us</a>
<a href="/services">Services</a><img src="/hero.jpg"></body></html>`;

createServer((req, res) => {
  if (req.url === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nAllow: /\n');
  if (req.url?.endsWith('.js')) return res.writeHead(200, { 'content-type': 'text/javascript' }).end('1');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
}).listen(Number(process.env.PORT ?? 5180), '127.0.0.1');
