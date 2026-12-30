/**
 * Prints fresh secrets for a new environment: an ES256 key pair for access tokens plus the
 * encryption key and hash pepper. Store them in the secret manager.
 *   pnpm keys:generate >> .env   (local only)
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const oneLine = (pem: string) => pem.trim().replace(/\n/g, '\\n');

console.log(
  `JWT_PRIVATE_KEY="${oneLine(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())}"`,
);
console.log(
  `JWT_PUBLIC_KEY="${oneLine(publicKey.export({ type: 'spki', format: 'pem' }).toString())}"`,
);
console.log(`JWT_KEY_ID=i-academy-${new Date().toISOString().slice(0, 10)}`);
console.log(`APP_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`);
console.log(`HASH_PEPPER=${randomBytes(32).toString('base64url')}`);
