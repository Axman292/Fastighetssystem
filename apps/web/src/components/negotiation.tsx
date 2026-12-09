'use client';

import { useCallback, useEffect, useState } from 'react';
import { SectionHeader } from '@/components/edit-form';
import { FieldDef, FormDialog } from '@/components/form';
import { Button, Card } from '@/components/ui';
import { api } from '@/lib/api';

/**
 * Förhandlingsordning (fastighet) och förhandlingsklausul (bostadsavtal) enligt
 * hyresförhandlingslagen. Hyran för lägenheterna bestäms då genom förhandling
 * med Hyresgästföreningen i stället för med indexklausul.
 */

export interface NegotiationClause {
  landlordParty: string;
  tenantParty: string;
  agreementDate: string | null;
}

export const NEGOTIATION_DEFAULTS = {
  landlordParty: 'Fastighetsägarna Syd',
  tenantParty: 'Hyresgästföreningen Region Syd',
};

const partyFields: FieldDef[] = [
  {
    key: 'landlordParty',
    label: 'Hyresvärdens part',
    required: true,
    half: true,
    placeholder: NEGOTIATION_DEFAULTS.landlordParty,
    hint: 'Den som tecknat förhandlingsordningen, t.ex. Fastighetsägarna Syd eller bolaget självt',
  },
  {
    key: 'tenantParty',
    label: 'Hyresgästorganisation',
    required: true,
    half: true,
    placeholder: NEGOTIATION_DEFAULTS.tenantParty,
  },
  { key: 'agreementDate', label: 'Förhandlingsordningen tecknad', type: 'date', half: true, hint: 'Frivilligt. Skrivs ut i avtalet om det fylls i.' },
];

/** Klausulens text, samma som i avtals-PDF:en. */
export function negotiationClauseText(n: NegotiationClause): string {
  return (
    `Hyresvärden och hyresgästen är överens om att hyran för lägenheten ska fastställas genom förhandling enligt den förhandlingsordning ` +
    `som gäller mellan ${n.landlordParty} och ${n.tenantParty}${n.agreementDate ? ` (tecknad ${n.agreementDate})` : ''}, ` +
    `eller den organisation som träder i någon av deras ställe. ` +
    `Hyran kan därmed ändras genom en förhandlingsöverenskommelse enligt hyresförhandlingslagen (1978:304).`
  );
}

// ---------------------------------------------------------------- fastighet

interface PropertyNegotiation extends NegotiationClause {
  note: string | null;
  contractsWithoutClause: number;
}

export function PropertyNegotiationSection({ propertyId, companyId, editable }: { propertyId: string; companyId: string; editable: boolean }) {
  const [row, setRow] = useState<PropertyNegotiation | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(() => {
    api<PropertyNegotiation | null>(`/properties/${propertyId}/negotiation`, { companyId }).then((r) => setRow(r && r.landlordParty ? r : null));
  }, [propertyId, companyId]);
  useEffect(load, [load]);

  if (row === undefined) return null;
  const missing = row?.contractsWithoutClause ?? 0;
  const fields: FieldDef[] = [
    ...partyFields,
    { key: 'note', label: 'Anteckning', type: 'textarea', placeholder: 'T.ex. vilka hus som omfattas eller var förhandlingsordningen finns' },
    ...(!row || missing > 0
      ? [
          {
            key: 'applyToContracts',
            label: row
              ? `Lägg in förhandlingsklausul i ${missing} befintliga bostadsavtal som saknar klausul`
              : 'Lägg också in förhandlingsklausul i befintliga bostadsavtal i fastigheten',
            hint: 'Avtal som har indexklausul ändras inte.',
            type: 'checkbox' as const,
          },
        ]
      : []),
  ];

  return (
    <section>
      <SectionHeader
        title="Förhandlingsordning"
        description="Om hyrorna förhandlas med Hyresgästföreningen. Nya bostadsavtal i fastigheten får då förhandlingsklausul i stället för indexklausul."
        actions={
          editable && (
            <>
              {row && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    await api(`/properties/${propertyId}/negotiation`, { method: 'DELETE', companyId });
                    setMessage('Förhandlingsordningen är borttagen. Klausuler i befintliga avtal ligger kvar.');
                    load();
                  }}
                >
                  Ta bort
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                {row ? 'Ändra' : 'Lägg till'}
              </Button>
            </>
          )
        }
      />
      <Card className="px-4 py-3 text-[13px]">
        {row ? (
          <>
            <dl className="grid grid-cols-1 gap-y-1.5 sm:grid-cols-[180px_1fr]">
              <dt className="text-ink-3">Mellan</dt>
              <dd>
                {row.landlordParty} och {row.tenantParty}
              </dd>
              <dt className="text-ink-3">Tecknad</dt>
              <dd className="tabular">{row.agreementDate ?? '–'}</dd>
              {row.note && (
                <>
                  <dt className="text-ink-3">Anteckning</dt>
                  <dd className="whitespace-pre-line">{row.note}</dd>
                </>
              )}
            </dl>
            {missing > 0 && (
              <p className="mt-3 text-[12px] text-warn">
                {missing === 1 ? '1 bostadsavtal' : `${missing} bostadsavtal`} i fastigheten saknar förhandlingsklausul. Välj Ändra för att lägga in den.
              </p>
            )}
          </>
        ) : (
          <span className="text-ink-3">Fastigheten har ingen förhandlingsordning. Hyrorna sätts direkt i avtalen.</span>
        )}
        {message && <p className="mt-3 text-[12px] text-good">{message}</p>}
      </Card>
      <FormDialog
        open={editing}
        title="Förhandlingsordning"
        fields={fields}
        initial={{ ...(row ?? NEGOTIATION_DEFAULTS), applyToContracts: true }}
        onClose={() => setEditing(false)}
        submit={async (body) => {
          const r = await api<{ applied: number }>(`/properties/${propertyId}/negotiation`, { method: 'PUT', body, companyId });
          setEditing(false);
          setMessage(r.applied ? `Sparat. Förhandlingsklausul inlagd i ${r.applied} bostadsavtal.` : 'Sparat.');
          load();
        }}
      />
    </section>
  );
}

// ---------------------------------------------------------------- avtal

export function NegotiationClauseDialog({
  open,
  contractId,
  companyId,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  contractId: string;
  companyId: string;
  initial: NegotiationClause | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <FormDialog
      open={open}
      title="Förhandlingsklausul"
      fields={partyFields}
      initial={initial ?? NEGOTIATION_DEFAULTS}
      onClose={onClose}
      submit={async (body) => {
        await api(`/contracts/${contractId}/negotiation-clause`, { method: 'PUT', body, companyId });
        onSaved();
      }}
    />
  );
}

export function NegotiationClauseCard({ clause }: { clause: NegotiationClause }) {
  return (
    <Card className="px-4 py-3 text-[13px]">
      <dl className="grid grid-cols-2 gap-y-1.5">
        <dt className="text-ink-3">Hyran bestäms</dt>
        <dd>Genom förhandling</dd>
        <dt className="text-ink-3">Förhandlingsordning mellan</dt>
        <dd>
          {clause.landlordParty} och {clause.tenantParty}
        </dd>
        <dt className="text-ink-3">Tecknad</dt>
        <dd className="tabular">{clause.agreementDate ?? '–'}</dd>
      </dl>
      <p className="mt-3 border-t border-line pt-3 text-[12px] text-ink-3">{negotiationClauseText(clause)}</p>
    </Card>
  );
}
