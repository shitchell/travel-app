// Checks the phone-check kit's lib/push.mjs from outside: node phone-check-push.mjs <push.mjs> <mode>
// Modes (each prints one JSON line):
//   roundtrip  encrypt to a receiver key pair made here, decrypt per RFC 8291 / RFC 8188 here
//   padding    the ciphertext lengths of several short plaintexts, padded to 256
//   vapid      a VAPID header for a push endpoint, its JWT checked against the public key
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const [libPath, mode] = process.argv.slice(2);
const lib = await import(pathToFileURL(libPath).href);
const pick = (name) => lib[name] ?? lib.default?.[name];
const encrypt = pick('encrypt');
const vapid = pick('vapid');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();

function receiver() {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  return { ua, auth: crypto.randomBytes(16) };
}

function decrypt(body, ua, auth) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idLength = body[20];
  const asPub = body.subarray(21, 21 + idLength);
  const ct = body.subarray(21 + idLength);
  const uaPub = ua.getPublicKey();
  const pseudoKeyIn = hmac(auth, ua.computeSecret(asPub));
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])]);
  const pseudoKey = hmac(salt, hmac(pseudoKeyIn, info));
  const contentKey = hmac(
    pseudoKey,
    Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary'),
  ).subarray(0, 16);
  const nonce = hmac(pseudoKey, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(
    0,
    12,
  );
  const d = crypto.createDecipheriv('aes-128-gcm', contentKey, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const rec = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let end = rec.length - 1;
  while (end >= 0 && rec[end] === 0) end--;
  if (rec[end] !== 2) throw new Error('no last-record delimiter');
  return { text: rec.subarray(0, end).toString(), rs, idLength };
}

const seal = (r, text, padTo) =>
  Buffer.from(encrypt(r.ua.getPublicKey('base64url'), r.auth.toString('base64url'), text, padTo));

if (mode === 'roundtrip') {
  const r = receiver();
  const msg = JSON.stringify({ title: 'Trip check: urgent message', body: 'Sent 14:03:12.' });
  const out = decrypt(seal(r, msg, 256), r.ua, r.auth);
  console.log(JSON.stringify({ same: out.text === msg, rs: out.rs, idLength: out.idLength }));
} else if (mode === 'padding') {
  const r = receiver();
  const lens = ['a', 'a short one', JSON.stringify({ title: 'x', body: 'y' })].map(
    (t) => seal(r, t, 256).length,
  );
  console.log(JSON.stringify({ lens }));
} else if (mode === 'vapid') {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
  const endpoint = 'https://push.example.org/send/abc';
  const header = vapid(endpoint, jwk, raw.toString('base64url'));
  const t = /t=([^,\s]+)/.exec(header)?.[1] ?? '';
  const k = /k=([^,\s]+)/.exec(header)?.[1] ?? '';
  const [h, p, s] = t.split('.');
  const ok = crypto.verify(
    'sha256',
    Buffer.from(`${h}.${p}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(s ?? '', 'base64url'),
  );
  const claims = JSON.parse(Buffer.from(p ?? '', 'base64url').toString() || '{}');
  console.log(JSON.stringify({ ok, aud: claims.aud, kMatches: k === raw.toString('base64url') }));
} else {
  console.error(`unknown mode: ${mode}`);
  process.exit(2);
}
