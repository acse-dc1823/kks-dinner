// Photos: shrunk in the browser, encrypted with the season key, stored as
// opaque files on the `photos` branch. Re-encoding through a canvas also
// drops the photo's metadata (GPS location included); only the time it was
// taken is read first (exif.js), for the admin's photo-date check.

import * as S from './store.js?v=13';
import { t } from './i18n.js?v=13';
import { takenAt } from './exif.js?v=13';

const FULL = 1440; // longest side, px
const THUMB = 240; // square thumbnail, px

const urls = new Map(); // path -> object URL, once decrypted
const pending = new Map(); // path -> Promise<object URL>
let ctx = null; // { gk, getToken }

export const init = (gk, getToken) => (ctx = { gk, getToken });
export const photoPath = (id, thumb = false) => `${S.CONF.photosDir}/${id}${thumb ? '.t' : ''}.bin`;

// A session can carry several photos (`photos: n`; older ones only `photo: true`).
// The first keeps the session's own id, so it is also what older copies of the
// site show; the others are <id>-1, <id>-2... and have no thumbnail.
export const MAX_PHOTOS = 4;
export const photoCount = (x) => (x.photo ? Math.max(1, Number(x.photos) || 1) : 0);
export const photoId = (id, i) => (i ? `${id}-${i}` : id);
export const photoPaths = (x) => Array.from({ length: photoCount(x) }, (_, i) => photoPath(photoId(x.id, i)));
export const cached = (path) => urls.get(path);

function encode(img, w, h, sx, sy, sw, sh, quality) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  return new Promise((res, rej) =>
    c.toBlob((b) => (b ? res(b) : rej(new Error('Could not process the photo'))), 'image/jpeg', quality),
  );
}

// iPhone photos (HEIC/HEIF) start with "ftyp" + one of these brands at byte 4.
export async function isHeic(file) {
  if (/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name || '')) return true;
  const head = new TextDecoder().decode(new Uint8Array(await file.slice(4, 12).arrayBuffer()));
  return /^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(head);
}

// Returns something canvas can draw. Safari (so every iPhone) opens HEIC by
// itself, and the iPhone photo picker hands over a JPEG anyway; Chrome, Firefox
// and Edge cannot, so for a HEIC there the converter (3 MB) is loaded, only then.
async function open(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
    return { src: img, w: img.naturalWidth, h: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
  }
  if (!(await isHeic(file))) throw new Error(t('photo.unreadable'));
  try {
    const { heicTo } = await import('./vendor/heic-to-1.6.7.js');
    const bmp = await heicTo({ blob: file, type: 'bitmap' });
    return { src: bmp, w: bmp.width, h: bmp.height, done: () => bmp.close() };
  } catch {
    throw new Error(t('photo.heicFailed'));
  }
}

// `taken` is when the photo was taken (from the original, before shrinking
// drops it), or null. Only that date is kept; the uploaded copy has no metadata.
export async function prepare(file, { thumb: withThumb = true } = {}) {
  let taken = null;
  try {
    taken = takenAt(new Uint8Array(await file.arrayBuffer()));
  } catch {
    /* unreadable here means no date; open() below reports a broken photo */
  }
  const pic = await open(file);
  try {
    const { src, w: W, h: H } = pic;
    const k = Math.min(1, FULL / Math.max(W, H));
    const full = await encode(src, Math.round(W * k), Math.round(H * k), 0, 0, W, H, 0.8);
    if (!withThumb) return { full, taken };
    const side = Math.min(W, H);
    const thumb = await encode(src, THUMB, THUMB, (W - side) / 2, (H - side) / 2, side, side, 0.72);
    return { full, thumb, taken };
  } finally {
    pic.done();
  }
}

export async function upload(gk, token, id, { full, thumb }) {
  // One after the other: two writes to the same branch at once would collide.
  for (const [blob, isThumb] of [[thumb, true], [full, false]]) {
    if (!blob) continue;
    const path = photoPath(id, isThumb);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await S.putBytes(token, path, S.CONF.photosBranch, await S.sealBytes(gk, bytes), 'photo');
    urls.set(path, URL.createObjectURL(blob));
  }
}

export function load(path) {
  if (urls.has(path)) return Promise.resolve(urls.get(path));
  if (!pending.has(path)) {
    const p = (async () => {
      const buf = await S.getBytes(ctx.getToken(), path, S.CONF.photosBranch);
      const url = URL.createObjectURL(new Blob([await S.unsealBytes(ctx.gk, buf)], { type: 'image/jpeg' }));
      urls.set(path, url);
      return url;
    })();
    p.catch(() => pending.delete(path));
    pending.set(path, p);
  }
  return pending.get(path);
}

// <img data-photo="path"> placeholders are filled once they come near the screen.
function show(img) {
  load(img.dataset.photo)
    .then((u) => {
      img.src = u;
      img.classList.add('ready');
    })
    .catch(() => img.classList.add('broken'));
}
const io =
  typeof IntersectionObserver === 'undefined'
    ? null
    : new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            io.unobserve(e.target);
            show(e.target);
          }
        },
        { rootMargin: '300px' },
      );

export function hydrate() {
  if (!ctx) return;
  io?.disconnect();
  for (const img of document.querySelectorAll('img[data-photo]:not(.ready)')) (io ? io.observe(img) : show(img));
}

// Markup for a photo: already decrypted ones render straight away.
export function img(path, cls = 'thumb', alt = '') {
  const u = urls.get(path);
  return u
    ? `<img class="${cls} ready" src="${u}" alt="${alt}">`
    : `<img class="${cls}" data-photo="${path}" alt="${alt}">`;
}
