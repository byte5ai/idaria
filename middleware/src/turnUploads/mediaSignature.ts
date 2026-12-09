// ADR-0415 — the leading bytes of an upload against the signatures the
// kernel knows (PDF, JPEG, PNG, GIF, HEIC). The kernel does not scan content;
// it only refuses a file whose bytes are a known type other than the one the
// channel stated, or a type the plugin did not declare.

/** Media types the kernel recognises by signature. */
export const SIGNATURE_MEDIA_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/heic'] as const;

const startsWith = (bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + prefix.length && prefix.every((value, index) => bytes[offset + index] === value);

const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));

/** Brands that mean HEIC (an `ftyp` box at offset 4). */
const HEIC_BRANDS: ReadonlySet<string> = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx']);
/** Generic HEIF major brands (AVIF uses them too): HEIC only with a HEIC compatible brand. */
const GENERIC_HEIF_BRANDS: ReadonlySet<string> = new Set(['mif1', 'msf1']);
const AVIF_BRANDS: ReadonlySet<string> = new Set(['avif', 'avis']);
/** Most compatible brands read from one `ftyp` box. */
const FTYP_MAX_BRANDS = 32;

const brandAt = (bytes: Uint8Array, offset: number): string =>
  String.fromCharCode(bytes[offset] ?? 0, bytes[offset + 1] ?? 0, bytes[offset + 2] ?? 0, bytes[offset + 3] ?? 0);

/** `true` for an `ftyp` box that names HEIC: by major brand, or a generic HEIF
 *  major brand with a HEIC compatible brand and no AVIF one (many phones). */
function isHeicFtyp(bytes: Uint8Array): boolean {
  const major = brandAt(bytes, 8);
  if (HEIC_BRANDS.has(major)) return true;
  if (!GENERIC_HEIF_BRANDS.has(major)) return false;
  const boxSize = ((bytes[0] ?? 0) << 24) | ((bytes[1] ?? 0) << 16) | ((bytes[2] ?? 0) << 8) | (bytes[3] ?? 0);
  const end = Math.min(boxSize >>> 0, bytes.length, 16 + FTYP_MAX_BRANDS * 4);
  let heic = false;
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    const brand = brandAt(bytes, offset);
    if (AVIF_BRANDS.has(brand)) return false;
    if (HEIC_BRANDS.has(brand)) heic = true;
  }
  return heic;
}

/** The media type the leading bytes show, or `undefined` for none the kernel knows. */
export function detectMediaType(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, ascii('%PDF-'))) return 'application/pdf';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(bytes, ascii('ftyp'), 4) && bytes.length >= 12 && isHeicFtyp(bytes)) return 'image/heic';
  return undefined;
}

/** Aliases channels state for the same type. */
const ALIASES: Readonly<Record<string, string>> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/heif': 'image/heic',
  'application/x-pdf': 'application/pdf',
};

/** A stated or declared media type in the form the kernel compares. */
export function canonicalMediaType(mediaType: string): string {
  const lower = mediaType.trim().toLowerCase();
  return ALIASES[lower] ?? lower;
}
