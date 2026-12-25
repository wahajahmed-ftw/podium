import type { Word } from '@shared/bridge-contract/bridge-contract';
import type { Pause, PauseKind } from '@core/pauses/pauses';
import { formatClock } from '../timer-ring/timer-ring';

/** How a marked pause reads in the transcript; natural pauses (under 1 s) are not marked. */
const PAUSE_MARK: Partial<Record<PauseKind, string>> = { beat: 'beat', hesitation: 'pause', 'long-hesitation': 'pause', 'long-pause': 'long pause' };

/** Every word is a button that replays from its start; fillers and pauses are marked in words, not by colour alone. */
export function TranscriptView({ words, fillerIds, pauses = [], onSeek }: { words: Word[]; fillerIds: ReadonlySet<number>; pauses?: Pause[]; onSeek: (ms: number) => void }) {
  const pauseAfter = new Map(pauses.filter((p) => PAUSE_MARK[p.kind]).map((p) => [p.afterWordId, p]));
  return (
    <p className="transcript">
      {words.map((w) => {
        const button = (
          <button type="button" className="word" title={`Replay from ${formatClock(Math.floor(w.startMs / 1000))}`} onClick={() => onSeek(w.startMs)}>
            {w.text}
          </button>
        );
        const pause = pauseAfter.get(w.id);
        return (
          <span key={w.id}>
            {fillerIds.has(w.id) ? <mark>{button}</mark> : button}{' '}
            {pause && (
              <>
                <span className={`pause-mark ${pause.kind.replace('long-', '')}`}>
                  {((pause.endMs - pause.startMs) / 1000).toFixed(1)} s {PAUSE_MARK[pause.kind]}
                </span>{' '}
              </>
            )}
          </span>
        );
      })}
    </p>
  );
}
