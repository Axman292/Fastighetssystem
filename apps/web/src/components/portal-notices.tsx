'use client';

import { Badge, Card } from './ui';
import type { PortalNotice } from '@/lib/portal';

/** Anslagstavlan på Mina sidor: ett kort per anslag, fästa anslag först. */
export function PortalNotices({ notices, compact }: { notices: PortalNotice[]; compact?: boolean }) {
  return (
    <div className="space-y-2">
      {notices.map((n) => (
        <Card key={n.id} className="px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {n.pinned && <Badge tone="accent">Viktigt</Badge>}
            <span className="text-[12px] text-ink-3">
              {n.propertyName ?? 'Alla fastigheter'} · {n.publishFrom}
            </span>
          </div>
          <div className="mt-1 text-[14.5px] font-semibold">{n.title}</div>
          <div className={compact ? 'mt-1 line-clamp-3 whitespace-pre-wrap text-[13.5px] leading-relaxed text-ink-2' : 'mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed text-ink-2'}>{n.body}</div>
        </Card>
      ))}
    </div>
  );
}
