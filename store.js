// Encryption (PBKDF2 + AES-GCM) and storage in this GitHub repo.
// Runs unchanged in the browser and in Node 18+.
//
// Keys:
// - Season 1 key: derived from the old group password. Opens the dinner pot,
//   the Season 1 log and the GitHub token.
// - Season 2 key: random. Opens the Season 2 log and every photo.
// - Personal key: derived from a person's name and own password. It opens
//   that person's box in users.enc.json, which holds the two keys above.

export const CONF = {
  owner: 'acse-dc1823',
  repo: 'kks-dinner',
  dataBranch: 'data',
  dataPath: 'data.enc.json', // season 1 dinner pot
  s1LogPath: 's1log.enc.json', // season 1 weekly log, from the spreadsheet
  s2Path: 's2.enc.json', // season 2 log
  photosBranch: 'photos',
  photosDir: 's2',
  configBranch: 'main',
  configPath: 'config.enc.json',
  usersBranch: 'main',
  usersPath: 'users.enc.json',
  salt: 'JxvCh8P7gTZkUA5QZE+iRA==',
  iterations: 600000,
  // Encrypted marker, used to check the password before anything else exists.
  check: { v: 1, iv: "Rxn9JEw+qvFrAP0L", ct: "JSqivFxO8hvvVhrcGNbFWIYFWlWI" },
};

const te = new TextEncoder();
const td = new TextDecoder();

export function toB64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromB64 = (s) => Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0));

async function pbkdf2(password, saltBytes, iterations = CONF.iterations) {
  const base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}
export const deriveKey = (password, salt = CONF.salt, iterations = CONF.iterations) =>
  pbkdf2(password, fromB64(salt), iterations);

// "Juan Carlos" / "juancarlos" / "Pernía" / "pernia" all log in the same way.
export const normName = (s) =>
  String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function deriveUserKey(username, password) {
  const salt = fromB64(CONF.salt);
  const who = te.encode(`user:${normName(username)}`);
  const bytes = new Uint8Array(salt.length + who.length);
  bytes.set(salt);
  bytes.set(who, salt.length);
  return pbkdf2(password, bytes);
}

export const newSeasonKey = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
export const exportKey = async (key) => toB64(await crypto.subtle.exportKey('raw', key));
export const importKey = (b64) =>
  crypto.subtle.importKey('raw', fromB64(b64), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);

export async function seal(key, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(value)));
  return { v: 1, iv: toB64(iv), ct: toB64(ct) };
}
export async function unseal(key, box) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.ct));
  return JSON.parse(td.decode(pt));
}

// Binary version for photos: 12-byte IV followed by the ciphertext.
export async function sealBytes(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return out;
}
export async function unsealBytes(key, buf) {
  const u8 = new Uint8Array(buf);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.subarray(0, 12) }, key, u8.subarray(12)));
}

// ---- GitHub contents API ----

export class HttpError extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
}

const api = (path) => `https://api.github.com/repos/${CONF.owner}/${CONF.repo}/${path}`;

async function gh(token, path, init = {}) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(api(path), { ...init, headers: { ...headers, ...init.headers }, cache: 'no-store' });
  if (!res.ok) throw new HttpError(res.status, `GitHub ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const fileB64 = (obj) => btoa(JSON.stringify(obj)); // boxes are pure ASCII

export async function readFile(token, path, branch) {
  const r = await gh(token, `contents/${path}?ref=${branch}`);
  return { box: JSON.parse(atob(r.content.replace(/\s/g, ''))), sha: r.sha };
}

export async function writeFile(token, path, branch, box, sha, message = 'update') {
  const body = { message, content: fileB64(box), branch };
  if (sha) body.sha = sha;
  const r = await gh(token, `contents/${path}`, { method: 'PUT', body: JSON.stringify(body) });
  return r.content.sha;
}

// GitHub answers 409 when someone else saved in between: wait a moment and redo.
async function retry409(run) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await run();
    } catch (e) {
      if (e.status !== 409) throw e;
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
    }
  }
  throw new Error('Could not save after several tries, someone else is editing. Try again.');
}

export async function loadJSON(key, token, path, branch = CONF.dataBranch) {
  const { box, sha } = await readFile(token, path, branch);
  return { data: await unseal(key, box), sha };
}
export const loadData = (key, token) => loadJSON(key, token, CONF.dataPath);

// Re-reads the latest version, applies fn, writes it back. Retries when someone
// else saved in between, so concurrent edits from friends never get lost.
export function mutateJSON(key, token, path, fn, branch = CONF.dataBranch) {
  return retry409(async () => {
    const { data, sha } = await loadJSON(key, token, path, branch);
    await fn(data);
    const newSha = await writeFile(token, path, branch, await seal(key, data), sha);
    return { data, sha: newSha };
  });
}
export const mutate = (key, token, fn) => mutateJSON(key, token, CONF.dataPath, fn);

// Same, for a file that is plain JSON (users.enc.json: its boxes are already sealed).
export function mutatePlain(token, path, branch, fn, message = 'update') {
  return retry409(async () => {
    const { box, sha } = await readFile(token, path, branch);
    await fn(box);
    await writeFile(token, path, branch, box, sha, message);
    return box;
  });
}

export function putBytes(token, path, branch, bytes, message = 'photo') {
  const body = JSON.stringify({ message, content: toB64(bytes), branch });
  return retry409(() => gh(token, `contents/${path}`, { method: 'PUT', body }));
}

// Photos never change once uploaded, so the cached raw file host is fine (and
// does not count towards the API limit). Falls back to the API when it is not
// there yet.
export async function getBytes(token, path, branch) {
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${CONF.owner}/${CONF.repo}/${branch}/${path}`);
    if (r.ok) return await r.arrayBuffer();
  } catch {}
  const headers = { Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(api(`contents/${path}?ref=${branch}`), { headers, cache: 'no-store' });
  if (!r.ok) throw new HttpError(r.status, `GitHub ${r.status}`);
  return r.arrayBuffer();
}

// ---- personal logins ----
// users.enc.json = { v: 1, boxes: [{ slot, iv, ct }] }. A box opens only with its
// owner's personal key and holds { id, name, gk (season 2 key), k1 (season 1 key) }.
// The slot is a random id, so the public file shows no names.

export async function makeBox(userKey, slot, payload) {
  return { slot, ...(await seal(userKey, payload)) };
}

export async function openBox(userKey, file) {
  for (const b of file?.boxes || []) {
    try {
      return { ...(await unseal(userKey, b)), slot: b.slot };
    } catch {}
  }
  return null;
}

// The copy the site serves can lag a few minutes behind a password change;
// `fresh` reads the repo directly instead.
export async function fetchUsers({ fresh = false } = {}) {
  if (!fresh && typeof location !== 'undefined') {
    try {
      const r = await fetch(CONF.usersPath, { cache: 'no-store' });
      if (r.ok) return await r.json();
    } catch {}
  }
  return (await readFile(null, CONF.usersPath, CONF.usersBranch)).box;
}

// 12 characters from 32 easy-to-read ones (no l/1/o/0): 60 random bits.
export function newPassword() {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  const s = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => abc[b & 31]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

export const uid = () => toB64(crypto.getRandomValues(new Uint8Array(9))).replace(/[+/=]/g, '');
