// Sign dist/SHA256SUMS for the auto-updater: writes dist/SHA256SUMS.sig (base64 Ed25519).
// The private key stays off GitHub, on the maintainer's machine:
//   node packaging/sign-release.mjs [key=~/.config/newsdesk-release/update-signing.key]
// The matching public key is built into packaging/update/newsdesk-update.mjs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const keyFile = process.argv[2] || path.join(os.homedir(), '.config/newsdesk-release/update-signing.key');
const dist = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
const sums = fs.readFileSync(path.join(dist, 'SHA256SUMS'));
const sig = crypto.sign(null, sums, fs.readFileSync(keyFile, 'utf8'));
const pub = fs.readFileSync(new URL('./update/newsdesk-update.mjs', import.meta.url), 'utf8').match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/)[0];
if (!crypto.verify(null, sums, pub, sig)) throw new Error('key does not match the public key in newsdesk-update.mjs');
fs.writeFileSync(path.join(dist, 'SHA256SUMS.sig'), sig.toString('base64') + '\n');
console.log('signed dist/SHA256SUMS → dist/SHA256SUMS.sig');
