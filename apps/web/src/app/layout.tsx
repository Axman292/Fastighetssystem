import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/inter';
import './globals.css';
import { themeScript } from '@/components/theme';

export const metadata: Metadata = {
  title: 'TerraMetry',
  description: 'TerraMetry: fastighetsförvaltning, hyresadministration och ekonomi för fastighetsägare',
};

/** Mobilen: sidan ritas i skärmens bredd i stället för som en förminskad datorsida. */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: skriptet sätter klassen dark innan React tar över.
    <html lang="sv" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
