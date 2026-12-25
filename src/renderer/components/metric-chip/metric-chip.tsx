import type { ReactNode } from 'react';
import type { Band } from '@core/fillers/fillers';

/** One report number: the band colour (not colour alone: the band is also in words) and the band edges on hover.
 * The spaces between the parts keep its text readable as one line ("Pace 142 wpm ● good"). */
export function MetricChip({ label, value, tone, band, edges, detail }: { label: string; value: ReactNode; tone?: Band; band?: string; edges?: string; detail?: ReactNode }) {
  return (
    <div className={`metric${tone ? ` band-${tone}` : ''}`} title={edges}>
      <span className="metric-label">{label}</span> <span className="metric-value">{value}</span>
      {band && <span className="metric-band"> ● {band}</span>}
      {detail && <span className="metric-detail"> {detail}</span>}
    </div>
  );
}
