// Login for the dashboard. Only one person has the password: the owner.
//
// How it works:
//   - The password is a Cloudflare secret (DASHBOARD_PASSWORD), never in code.
//   - After a correct login the browser gets a signed cookie that lasts 7 days.
//     The signature is made with a key derived from the password, so changing
//     the password logs out every browser at once.
//   - The cookie is HttpOnly (page scripts cannot read it), Secure (HTTPS only)
//     and SameSite=Strict (other sites cannot use it).

export const COOKIE_NAME = '__Host-npcdash';
export const SESSION_SECONDS = 7 * 24 * 60 * 60;
const MIN_PASSWORD_LENGTH = 16;

const encoder = new TextEncoder();

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Compares two strings in time that does not depend on where they differ.
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i += 1) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// The dashboard refuses to work at all with a missing or short password.
export function passwordIsUsable(password) {
  return typeof password === 'string' && password.length >= MIN_PASSWORD_LENGTH;
}

async function hmac(keyText, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(keyText), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

// Hashing both sides first means the comparison always runs over equal lengths.
export async function checkPassword(given, real) {
  if (!passwordIsUsable(real) || typeof given !== 'string' || given.length === 0 || given.length > 512) return false;
  const [a, b] = await Promise.all([hmac('pw-compare', given), hmac('pw-compare', real)]);
  return safeEqual(a, b);
}

const signingKey = (password) => hmac('npc-dashboard-cookie-key', password);

export async function makeSessionCookie(password, nowMs = Date.now()) {
  const expires = Math.floor(nowMs / 1000) + SESSION_SECONDS;
  const signature = await hmac(await signingKey(password), `v1.${expires}`);
  const value = `v1.${expires}.${signature}`;
  return `${COOKIE_NAME}=${value}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
}

export const clearSessionCookie = () => `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

export async function isLoggedIn(request, password, nowMs = Date.now()) {
  if (!passwordIsUsable(password)) return false;
  const value = readCookie(request, COOKIE_NAME);
  if (!value) return false;
  const match = /^v1\.(\d{1,12})\.([0-9a-f]{64})$/.exec(value);
  if (!match) return false;
  const expires = Number(match[1]);
  if (expires * 1000 <= nowMs) return false;
  const expected = await hmac(await signingKey(password), `v1.${expires}`);
  return safeEqual(match[2], expected);
}
