// Photos: shrunk in the browser, encrypted with the season key, stored as
// opaque files on the `photos` branch. Re-encoding through a canvas also
// drops the photo's metadata (GPS location included).

import * as S from './store.js?v=6';

const FULL = 1440; // longest side, px
const THUMB = 240; // square thumbnail, px

const urls = new Map(); // path -> object URL, once decrypted
const pending = new Map(); // path -> Promise<object URL>
let ctx = null; // { gk, getToken }

export const init = (gk, getToken) => (ctx = { gk, getToken });
export const photoPath = (id, thumb = false) => `${S.CONF.photosDir}/${id}${thumb ? '.t' : ''}.bin`;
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

export async function prepare(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      throw new Error("This photo can't be read in this browser. Try a JPEG, PNG or a screenshot.");
    }
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    const k = Math.min(1, FULL / Math.max(W, H));
    const full = await encode(img, Math.round(W * k), Math.round(H * k), 0, 0, W, H, 0.8);
    const side = Math.min(W, H);
    const thumb = await encode(img, THUMB, THUMB, (W - side) / 2, (H - side) / 2, side, side, 0.72);
    return { full, thumb };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function upload(gk, token, id, { full, thumb }) {
  // One after the other: two writes to the same branch at once would collide.
  for (const [blob, isThumb] of [[thumb, true], [full, false]]) {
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
