/**
 * Kontroll att en uppladdad fils innehåll stämmer med filtypen som webbläsaren angav
 * (SECURITY_REVIEW 28). Webbläsaren skickar bara en uppgift om typen, som går att ändra;
 * här läses filens första byte.
 */
function startsWith(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

const ascii = (buf: Buffer, from: number, to: number) => buf.subarray(from, to).toString('latin1');

/** Sant när filens innehåll ser ut som den angivna typen. Okända typer godkänns aldrig. */
export function contentMatchesType(mime: string, buf: Buffer): boolean {
  if (!buf?.length) return false;
  switch (mime) {
    case 'application/pdf':
      // %PDF- kan ha några byte skräp före enligt standarden
      return buf.subarray(0, 1024).includes(Buffer.from('%PDF-'));
    case 'image/png':
      return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return startsWith(buf, [0xff, 0xd8, 0xff]);
    case 'image/gif':
      return ascii(buf, 0, 4) === 'GIF8';
    case 'image/webp':
      return ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP';
    case 'image/heic':
    case 'image/heif':
      return ascii(buf, 4, 8) === 'ftyp' && /^(heic|heix|hevc|hevx|mif1|msf1|heif)$/.test(ascii(buf, 8, 12));
    case 'image/tiff':
      return startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a]);
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return startsWith(buf, [0x50, 0x4b, 0x03, 0x04]);
    case 'application/msword':
    case 'application/vnd.ms-excel':
      return startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    case 'text/plain':
      return !buf.subarray(0, 8192).includes(0);
    default:
      return false;
  }
}

/**
 * Största tillåtna storlek på ett helt uppladdningsanrop (alla filer tillsammans).
 * Filerna läses in i minnet, och testmiljön har 512 MB delat mellan webb och API.
 * Importcentret får mer, eftersom flera exportfiler från Hogia laddas upp samtidigt.
 */
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
export const MAX_IMPORT_UPLOAD_BYTES = 80 * 1024 * 1024;

export function uploadLimitFor(path: string): number {
  return /^\/(imports|import)(\/|$)/.test(path) ? MAX_IMPORT_UPLOAD_BYTES : MAX_UPLOAD_BYTES;
}
