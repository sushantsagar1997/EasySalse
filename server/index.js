import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { openDatabase } from './db.js';
import { DEMO_LOGINS, seedDemo } from './demo.js';
import { createDeviceSetup } from './device-setup.js';
import { loadCertificates, localHosts } from './tls.js';

const config = readConfig({ demo: process.argv.includes('--demo') });
fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });

let hosts = localHosts();
const certificates = await loadCertificates(config.certificateDir, hosts);
const db = openDatabase(config.databaseFile);
const setupCode = crypto.randomInt(0, 100_000_000).toString().padStart(8, '0');
const { app, ctx } = await createApp({ db, config: { ...config, setupCode } });
if (config.demo) await seedDemo(ctx);

const httpsServer = https.createServer({ key: certificates.key, cert: certificates.cert, minVersion: 'TLSv1.2' }, app);
const httpServer = http.createServer(createDeviceSetup({ httpsPort: config.httpsPort, caCert: certificates.caCert }));

const listen = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '0.0.0.0', resolve);
});

try {
  await listen(httpsServer, config.httpsPort);
  await listen(httpServer, config.httpPort);
} catch (error) {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`\nPort ${error.port} is already in use. The cafe app may already be running in another window.\n`);
  process.exit(1);
}

function printAddresses() {
  const names = [...hosts.ips, ...hosts.names];
  console.log(`\nCafe POS is running${config.demo ? ' with DEMO data' : ''}. Keep this window open.\n`);
  console.log(`  On this computer:    https://localhost:${config.httpsPort}`);
  for (const name of names) console.log(`  On other devices:    https://${name}:${config.httpsPort}`);
  if (!names.length) console.log('  No Wi-Fi found yet. Other devices can connect once this computer joins the cafe Wi-Fi.');
  console.log(`\n  First time on a new device, open:  http://${names[0] ?? 'localhost'}:${config.httpPort}`);
  console.log(`  Certificate fingerprint: ${new crypto.X509Certificate(certificates.caCert).fingerprint256}`);
  console.log(`  Data folder: ${config.dataDir}`);
  console.log(`  Backups: ${config.backupDir}${config.backupCopyDir ? ` and ${config.backupCopyDir}` : ''}\n`);
}

printAddresses();
if (config.demo) {
  for (const login of DEMO_LOGINS) console.log(`  Demo login: ${login.username} / ${login.password}`);
} else if (db.prepare('SELECT count(*) AS n FROM users').get().n === 0) {
  console.log(`  SETUP CODE: ${setupCode}   (type this on the first screen to create the first owner)\n`);
}

// Only now, because a second copy of the app stops at the port check above and must not do background work.
for (const module of ctx.modules) module.start?.(ctx);

// Wi-Fi may connect after the server starts, and the router may give this computer a new address.
setInterval(async () => {
  try {
    const current = localHosts();
    const changed = JSON.stringify(current) !== JSON.stringify(hosts);
    const { key, cert } = await loadCertificates(config.certificateDir, current);
    httpsServer.setSecureContext({ key, cert, minVersion: 'TLSv1.2' });
    hosts = current;
    if (changed) printAddresses();
  } catch (error) {
    console.error('Could not update the certificate:', error);
  }
}, 30_000).unref();

function stop() {
  httpServer.close();
  httpsServer.close(() => {
    db.close();
    process.exit(0);
  });
  httpsServer.closeIdleConnections();
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
