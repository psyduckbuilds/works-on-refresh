// Serves the demo at every path, the way a single-page app host does. Usage: node demo/serve.mjs [port]
import fs from 'node:fs';
import http from 'node:http';
const port = Number(process.argv[2] ?? 4500);
const html = fs.readFileSync(new URL('./index.html', import.meta.url));
http.createServer((_, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(html); }).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
