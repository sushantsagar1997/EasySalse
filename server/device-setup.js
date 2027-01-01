import crypto from 'node:crypto';
import express from 'express';

/**
 * A small plain-HTTP site with one job: help a new device trust the cafe computer, then send it to
 * the real app over HTTPS. It has no access to the database, and no login ever goes through it.
 */
export function createDeviceSetup({ httpsPort, caCert }) {
  const app = express();
  app.disable('x-powered-by');
  const certificate = new crypto.X509Certificate(caCert);

  app.get('/cafe-pos.crt', (req, res) => {
    res.set({ 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="cafe-pos.crt"' });
    res.send(certificate.raw);
  });

  app.get('/', (req, res) => {
    const host = /^[a-z0-9.-]+$/i.test(req.hostname ?? '') ? req.hostname : 'localhost';
    const url = `https://${host}:${httpsPort}/`;
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Set up this device</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:36rem;margin:2rem auto;padding:0 1rem;color:#26201b;background:#faf7f2}
a.button{display:block;padding:1rem;margin:1rem 0;border-radius:.6rem;background:#7a3e1d;color:#fff;text-align:center;text-decoration:none}
li{margin:.5rem 0}</style>
<h1>Set up this device</h1>
<p>Do this once on each tablet, laptop or phone, so that it trusts the cafe computer.</p>
<a class="button" href="/cafe-pos.crt">1. Download the cafe certificate</a>
<ul>
<li><b>Android:</b> Settings, then search for "CA certificate", install, and pick the downloaded file.</li>
<li><b>iPhone or iPad:</b> Settings, Profile Downloaded, Install. Then Settings, General, About, Certificate Trust Settings, and switch it on.</li>
<li><b>Windows:</b> open the file, Install Certificate, Current User, "Place all certificates in the following store", Trusted Root Certification Authorities.</li>
</ul>
<p>Before you trust it, open the certificate details on this device and check that the SHA-256 fingerprint matches the one in the window on the cafe computer.</p>
<a class="button" href="${url}">2. Open the cafe app</a>
</html>`);
  });
  app.use((req, res) => res.redirect('/'));
  return app;
}
