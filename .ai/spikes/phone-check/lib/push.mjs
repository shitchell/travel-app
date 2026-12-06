// RFC 8291 / RFC 8188 (aes128gcm) web push encryptor from the subscription's keys only, plus a
// VAPID (RFC 8292) header. A port of spike 3's ece.js, which was checked against http_ece.
import crypto from 'node:crypto';

const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();

// encrypt(p256dh, auth, text, padTo = 0, rs = 4096) -> Buffer: header, sender key, one record.
export function encrypt(p256dhB64u, authB64u, plaintext, padTo = 0, rs = 4096) {
  const uaPub = Buffer.from(p256dhB64u, 'base64url');
  const auth = Buffer.from(authB64u, 'base64url');
  const as = crypto.createECDH('prime256v1');
  as.generateKeys();
  const asPub = as.getPublicKey();
  const shared = as.computeSecret(uaPub);
  const authKey = hmac(auth, shared);
  const keyInput = hmac(
    authKey,
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])]),
  );
  const salt = crypto.randomBytes(16);
  const pseudoKey = hmac(salt, keyInput);
  const contentKey = hmac(
    pseudoKey,
    Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary'),
  ).subarray(0, 16);
  const nonce = hmac(pseudoKey, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(
    0,
    12,
  );
  const pt = Buffer.from(plaintext);
  const padLen = Math.max(0, padTo - pt.length - 1);
  const rec = Buffer.concat([pt, Buffer.from([2]), Buffer.alloc(padLen)]);
  if (rec.length + 16 > rs) throw new Error('single record only');
  const g = crypto.createCipheriv('aes-128-gcm', contentKey, nonce);
  const ct = Buffer.concat([g.update(rec), g.final(), g.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(rs, 16);
  head[20] = asPub.length;
  return Buffer.concat([head, asPub, ct]);
}

// vapid(endpoint, privateJwk, publicB64u) -> the Authorization header value.
export function vapid(endpoint, privateJwk, pubB64u, sub = 'mailto:phone-check@example.org') {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data =
    b({ typ: 'JWT', alg: 'ES256' }) +
    '.' +
    b({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub });
  const key = crypto.createPrivateKey({ key: privateJwk, format: 'jwk' });
  const sig = crypto
    .sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
  return `vapid t=${data}.${sig}, k=${pubB64u}`;
}
