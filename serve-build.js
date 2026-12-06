/* Minimal static server for the production build with SPA fallback.
 * Usage: npm run serve:build  (defaults to http://localhost:3000)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, 'build');
const port = Number(process.env.PORT) || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

http
  .createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const candidate = path.normalize(path.join(root, urlPath));

    if (!candidate.startsWith(root)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.stat(candidate, (err, stat) => {
      if (!err && stat.isFile()) {
        sendFile(res, candidate);
        return;
      }
      // SPA fallback: /room/BID-1234 and any unknown route render the app.
      sendFile(res, path.join(root, 'index.html'));
    });
  })
  .listen(port, () => {
    console.log(`BIDWAR build served at http://localhost:${port}`);
  });
