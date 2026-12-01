'use client';

import { PortalFrame, PortalProvider } from '@/components/portal-frame';

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <PortalProvider>
      <PortalFrame>{children}</PortalFrame>
    </PortalProvider>
  );
}
