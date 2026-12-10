import type { NextConfig } from 'next';

const apiUrl = process.env.API_URL ?? 'http://127.0.0.1:4000';
const dev = process.env.NODE_ENV !== 'production';

/**
 * Innehållspolicy (CSP): sidan får bara hämta skript, bilder, typsnitt och data från
 * den egna adressen. Next.js lägger in små skript direkt i sidan, därför 'unsafe-inline'
 * för skript och stilar. I utvecklingsläge behövs även 'unsafe-eval'.
 * frame-ancestors 'none': ingen annan sida får visa systemet i en ram (skydd mot klickkapning).
 * blob: behövs för PDF-förhandsvisningen och nedladdningar som skapas i webbläsaren.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
  "frame-src 'self' blob:",
  "object-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Säkerhetsrubriker på alla sidor och API-svar (SECURITY_REVIEW 11). */
const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Länkar med engångsnycklar (felanmälan, arbetsorder, nytt lösenord) ska inte läcka till andra sajter.
  { key: 'Referrer-Policy', value: 'same-origin' },
  // Webbläsaren ska alltid använda https i två år. Ignoreras av webbläsaren över vanlig http (lokalt).
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const config: NextConfig = {
  // Webbläsaren pratar bara med webbservern; /api skickas vidare till API:et
  // så att sessionscookien är på samma domän.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/:path*` }];
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  poweredByHeader: false,
};

export default config;
