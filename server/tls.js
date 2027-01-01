import 'reflect-metadata';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(crypto.webcrypto);
const KEY = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const DAY = 24 * 60 * 60 * 1000;

// The cafe's own certificate authority can only vouch for addresses inside a home or cafe network.
// If its key were ever stolen, it still could not be used to fake a bank or an email site.
const PRIVATE_RANGES = [
  ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['100.64.0.0', 10], // 100.64/10 is used by private networks such as Tailscale
];
const LOCAL_NAMES = ['localhost', 'local'];
const privateList = new net.BlockList();
for (const [address, bits] of PRIVATE_RANGES) privateList.addSubnet(address, bits);

/** The names and addresses that other devices can use to open this computer. */
export function localHosts() {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter((item) => item.family === 'IPv4' && !item.internal && privateList.check(item.address))
    .map((item) => item.address).sort();
  const name = os.hostname().toLowerCase().replace(/\.local$/, '');
  return { ips, names: /^[a-z0-9-]+$/.test(name) ? [`${name}.local`] : [] };
}

/**
 * Returns {key, cert, caCert} for the HTTPS server, creating what is missing in `dir`.
 * The authority is made once, so each device only has to trust it once. The server certificate is
 * made again whenever the computer's address changes or the certificate is close to its end date.
 */
export async function loadCertificates(dir, hosts) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = (name) => path.join(dir, name);
  const read = (name) => fs.readFileSync(file(name), 'utf8');

  if (!fs.existsSync(file('ca.pem'))) {
    const made = await createAuthority();
    save(file('ca.key'), made.key);
    save(file('ca.pem'), made.cert);
  }
  const caCert = read('ca.pem');

  const wanted = [...hosts.names, 'localhost', ...hosts.ips, '127.0.0.1'];
  if (!isUsable(file('server.pem'), file('server.key'), caCert, wanted)) {
    const made = await createServerCertificate(caCert, read('ca.key'), wanted);
    save(file('server.key'), made.key);
    save(file('server.pem'), made.cert);
  }
  return { key: read('server.key'), cert: read('server.pem'), caCert };
}

function save(name, contents) {
  fs.writeFileSync(`${name}.new`, contents, { mode: 0o600 });
  fs.renameSync(`${name}.new`, name);
}

function isUsable(certFile, keyFile, caCert, wanted) {
  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) return false;
  const cert = new crypto.X509Certificate(fs.readFileSync(certFile));
  return cert.verify(new crypto.X509Certificate(caCert).publicKey)
    && cert.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(keyFile)))
    && Date.parse(cert.validTo) - Date.now() > 30 * DAY
    && wanted.every((host) => (net.isIP(host) ? cert.checkIP(host) : cert.checkHost(host)));
}

const serial = () => `01${crypto.randomBytes(15).toString('hex')}`;
const exportKey = (key) => crypto.KeyObject.from(key).export({ type: 'pkcs8', format: 'pem' });

async function createAuthority() {
  const keys = await crypto.webcrypto.subtle.generateKey(KEY, true, ['sign', 'verify']);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial(),
    name: `CN=Cafe POS local authority ${crypto.randomBytes(3).toString('hex')}`,
    notBefore: new Date(Date.now() - DAY),
    notAfter: new Date(Date.now() + 3650 * DAY),
    signingAlgorithm: KEY,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      new x509.Extension('2.5.29.30', true, nameConstraints()),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return { key: exportKey(keys.privateKey), cert: cert.toString('pem') };
}

async function createServerCertificate(caPem, caKeyPem, hosts) {
  const ca = new x509.X509Certificate(caPem);
  const pkcs8 = crypto.createPrivateKey(caKeyPem).export({ type: 'pkcs8', format: 'der' });
  const signingKey = await crypto.webcrypto.subtle.importKey('pkcs8', pkcs8, KEY, false, ['sign']);
  const keys = await crypto.webcrypto.subtle.generateKey(KEY, true, ['sign', 'verify']);
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: serial(),
    subject: 'CN=Cafe POS',
    issuer: ca.subject,
    notBefore: new Date(Date.now() - DAY),
    notAfter: new Date(Date.now() + 397 * DAY), // phones reject certificates that last much longer
    signingAlgorithm: KEY,
    publicKey: keys.publicKey,
    signingKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension(hosts.map((value) => ({ type: net.isIP(value) ? 'ip' : 'dns', value }))),
      await x509.AuthorityKeyIdentifierExtension.create(ca.publicKey),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return { key: exportKey(keys.privateKey), cert: cert.toString('pem') };
}

/** The X.509 "name constraints" extension (RFC 5280, 4.2.1.10), written out as DER bytes. */
function nameConstraints() {
  const der = (tag, ...parts) => {
    const body = Buffer.concat(parts);
    const length = body.length < 128 ? [body.length] : [0x81, body.length];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
  };
  const ip = (address) => Buffer.from(address.split('.').map(Number));
  const netmask = (bits) => {
    const mask = Buffer.alloc(4);
    mask.writeUInt32BE((0xffffffff << (32 - bits)) >>> 0);
    return mask;
  };
  const subtrees = [
    ...LOCAL_NAMES.map((name) => der(0x30, der(0x82, Buffer.from(name)))),
    ...PRIVATE_RANGES.map(([address, bits]) => der(0x30, der(0x87, ip(address), netmask(bits)))),
  ];
  return der(0x30, der(0xa0, ...subtrees));
}
