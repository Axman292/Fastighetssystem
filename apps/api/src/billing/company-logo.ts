import PDFDocument from 'pdfkit';
import type { PoolClient } from 'pg';

/** Bolagets logotyp som den används i PDF:erna. */
export interface CompanyLogo {
  /** Ändras när logotypen byts, används som nyckel i cachen */
  key: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  content: Buffer;
}

/** Största fil som tas emot. En logotyp på en faktura behöver sällan vara större än några hundra kB. */
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;

// Logotyperna hålls i minnet så att en körning med hundratals avier inte läser samma bild från databasen varje gång.
const cache = new Map<string, CompanyLogo>();

export async function loadCompanyLogo(client: PoolClient, companyId: string): Promise<CompanyLogo | null> {
  const meta = (
    await client.query<{ updatedAt: Date }>(`select updated_at as "updatedAt" from company_logo where company_id = $1`, [companyId])
  ).rows[0];
  if (!meta) return null;
  const key = `${companyId}:${meta.updatedAt.getTime()}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const row = (
    await client.query(`select mime_type as "mimeType", width, height, content from company_logo where company_id = $1`, [companyId])
  ).rows[0];
  if (!row) return null;
  const logo: CompanyLogo = { key, ...row };
  for (const k of cache.keys()) if (k.startsWith(`${companyId}:`)) cache.delete(k);
  if (cache.size >= 50) cache.delete(cache.keys().next().value as string);
  cache.set(key, logo);
  return logo;
}

/**
 * Lägger logotypen på bolagsuppgifterna utan att den följer med när uppgifterna
 * skickas som JSON (fakturan visas också i webben och ska inte bära med sig bilden).
 */
export function attachLogo<T extends object>(info: T, logo: CompanyLogo | null): T {
  Object.defineProperty(info, 'logo', { value: logo, enumerable: false, writable: true, configurable: true });
  return info;
}

/**
 * Kontrollerar att filen är en PNG- eller JPG-bild som går att lägga i en PDF
 * och returnerar dess storlek i bildpunkter. Kastar ett fel med en begriplig text annars.
 */
export function inspectLogo(buffer: Buffer, mimeType: string): { mimeType: 'image/png' | 'image/jpeg'; width: number; height: number } {
  const isPng = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  if (!isPng && !isJpeg) {
    if (/svg/.test(mimeType) || buffer.subarray(0, 200).toString('utf8').includes('<svg')) {
      throw new Error('SVG-bilder kan inte läggas på fakturan. Spara logotypen som PNG (helst med genomskinlig bakgrund) eller JPG och försök igen.');
    }
    throw new Error('Logotypen måste vara en PNG- eller JPG-bild.');
  }
  try {
    const img = (new PDFDocument({ autoFirstPage: false }) as unknown as { openImage(b: Buffer): { width: number; height: number } }).openImage(buffer);
    if (!img.width || !img.height) throw new Error('tom');
    return { mimeType: isPng ? 'image/png' : 'image/jpeg', width: img.width, height: img.height };
  } catch {
    throw new Error('Bilden gick inte att läsa. Spara om den som PNG eller JPG (inte "interlaced"/"progressiv") och försök igen.');
  }
}
