import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-canvas p-6 text-center">
      <h1 className="text-xl font-semibold text-ink">Sidan finns inte</h1>
      <p className="text-[13px] text-ink-2">Adressen kan vara felskriven eller så har sidan flyttats.</p>
      <Link href="/" className="text-[13px] font-medium text-accent hover:text-accent-hover">
        Till översikten
      </Link>
    </main>
  );
}
