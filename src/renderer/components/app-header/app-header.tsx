import type { ReactNode } from 'react';

export type Tab = 'home' | 'history' | 'setup';
const TABS: [Tab, string][] = [
  ['home', 'Practice'],
  ['history', 'History'],
  ['setup', 'Setup'],
];

/**
 * The brand bar on every light screen; the nav is left out where leaving would drop work in progress (Processing, Research).
 * `children` fill the right-hand side instead. The streak shows only while there is one: no zero, no "at risk".
 */
export function AppHeader({ current, onNavigate, streak, children }: { current?: Tab; onNavigate?: (tab: Tab) => void; streak?: number; children?: ReactNode }) {
  return (
    <header className="app-header">
      <div className="brand">Podium</div>
      {onNavigate && (
        <nav aria-label="Main">
          {TABS.map(([tab, label]) => (
            <button key={tab} type="button" aria-current={tab === current ? 'page' : undefined} onClick={() => onNavigate(tab)}>
              {label}
            </button>
          ))}
        </nav>
      )}
      {!!streak && (
        <div className="streak">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3c1 3 4 5 4 9a4 4 0 0 1-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 0-8z" />
          </svg>
          {streak}-day streak
        </div>
      )}
      {children}
    </header>
  );
}
