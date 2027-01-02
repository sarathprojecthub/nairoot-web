import type { ReactNode } from 'react';
import { BrandLogo } from '@/components/ui/BrandLogo';

/** Centered card for the short account steps (contact number, policy acceptance). Same brand seal, surface and type as the sign-in card. */
export function AccountStepCard({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-ivory px-5 py-12">
      <div className="relative w-full max-w-md">
        <div className="absolute -top-7 left-1/2 z-10 -translate-x-1/2">
          <span className="flex h-14 w-14 items-center justify-center rounded-full border border-gold/40 bg-cream shadow-card">
            <BrandLogo className="h-11 w-11" />
          </span>
        </div>
        <div className="rounded-3xl border border-line bg-cream/95 px-6 pb-7 pt-12 shadow-card sm:px-8">
          <h1 className="text-center font-serif text-2xl font-semibold tracking-tight text-charcoal">{title}</h1>
          <p className="mx-auto mt-2 max-w-xs text-center text-sm leading-relaxed text-muted">{subtitle}</p>
          <div className="mt-6">{children}</div>
        </div>
      </div>
    </div>
  );
}
