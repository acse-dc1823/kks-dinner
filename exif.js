// When a photo was taken, read from the original file before it is shrunk
// (shrinking drops all metadata). Only the date tags are read: nothing else,
// GPS included, ever leaves this file. Works for JPEG, HEIC (both carry an
// "Exif\0\0" block) and PNG (an "eXIf" chunk). No imports, so Node can test it.

// Where the TIFF structure inside the EXIF block starts, or -1.
function findTiff(b) {
  for (let i = 0; i + 10 < b.length; i++) {
    // "Exif\0\0" then "II*\0" (little-endian) or "MM\0*" (big-endian)
    if (b[i] === 0x45 && b[i + 1] === 0x78 && b[i + 2] === 0x69 && b[i + 3] === 0x66 && b[i + 4] === 0 && b[i + 5] === 0 && isTiff(b, i + 6)) return i + 6;
    // PNG chunk type "eXIf", whose data is the TIFF structure itself
    if (b[i] === 0x65 && b[i + 1] === 0x58 && b[i + 2] === 0x49 && b[i + 3] === 0x66 && isTiff(b, i + 4)) return i + 4;
  }
  return -1;
}
const isTiff = (b, i) =>
  (b[i] === 0x49 && b[i + 1] === 0x49 && b[i + 2] === 42 && b[i + 3] === 0) ||
  (b[i] === 0x4d && b[i + 1] === 0x4d && b[i + 2] === 0 && b[i + 3] === 42);

const TAG = { exifIfd: 0x8769, dateTime: 0x0132, original: 0x9003, digitized: 0x9004, offset: 0x9010, offsetOriginal: 0x9011 };

// "2026-12-01T18:23:03+01:00" (offset only when the camera wrote one), or null.
export function takenAt(bytes) {
  try {
    const t0 = findTiff(bytes);
    if (t0 < 0) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset + t0, bytes.length - t0);
    const le = dv.getUint16(0) === 0x4949;
    const u16 = (o) => dv.getUint16(o, le);
    const u32 = (o) => dv.getUint32(o, le);
    // ASCII values over 4 bytes live at an offset; up to 4 sit in the entry.
    const ifd = (off) => {
      const out = {};
      const n = u16(off);
      for (let i = 0; i < n && i < 500; i++) {
        const e = off + 2 + i * 12;
        if (u16(e + 2) !== 2) continue; // ASCII only: every tag we want is text
        const count = u32(e + 4);
        const at = count <= 4 ? e + 8 : u32(e + 8);
        let s = '';
        for (let k = 0; k < count && k < 64; k++) {
          const c = dv.getUint8(at + k);
          if (!c) break;
          s += String.fromCharCode(c);
        }
        out[u16(e)] = s.trim();
      }
      // the EXIF sub-directory pointer is a LONG, so read it separately
      for (let i = 0; i < n && i < 500; i++) {
        const e = off + 2 + i * 12;
        if (u16(e) === TAG.exifIfd) out.exifIfd = u32(e + 8);
      }
      return out;
    };
    const top = ifd(u32(4));
    const sub = top.exifIfd ? ifd(top.exifIfd) : {};
    // The moment the shutter fired; DateTime (top level) changes on edits, so it is the last resort.
    const raw = sub[TAG.original] || sub[TAG.digitized] || top[TAG.dateTime];
    const m = /^(\d{4}):(\d\d):(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(raw || '');
    if (!m || m[1] === '0000' || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31 || +m[4] > 23) return null;
    const off = sub[TAG.offsetOriginal] || sub[TAG.offset] || '';
    return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${/^[+-]\d\d:\d\d$/.test(off) ? off : ''}`;
  } catch {
    return null; // truncated or odd file: no date rather than a wrong one
  }
}
