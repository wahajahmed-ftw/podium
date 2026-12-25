import type { ReportMetrics } from '../local-report/local-report';

/** Bump when an anchor or weight changes: History re-scores every speech from its metrics.json (session-store). */
export const SCORING_VERSION = 1;

/** [measure, score] pairs, measure ascending: linear in between, flat past either end. First guesses until labelled recordings calibrate them. */
type Anchors = readonly (readonly [number, number])[];
export const ANCHORS = {
  pace: [[90, 3], [125, 10], [155, 10], [190, 3]],
  fillersPerMin: [[0, 10], [2, 8], [4, 5], [8, 1]],
  // 6 → 1 carries the 0–3 slope on, so a speech full of stalls is not still a 5.
  hesitationsPerMin: [[0, 10], [3, 5], [6, 1]],
  pitchSdSt: [[1.2, 2], [2, 5], [3.5, 10]],
  // 30 → 1 likewise carries the 50–70 slope on below 50 %.
  eyeContactPct: [[30, 1], [50, 4], [70, 7], [90, 10]],
} satisfies Record<string, Anchors>;

export function fromAnchors(x: number, anchors: Anchors): number {
  const i = anchors.findIndex(([at]) => x <= at);
  if (i === 0) return anchors[0][1];
  if (i === -1) return anchors.at(-1)![1];
  const [[x0, s0], [x1, s1]] = [anchors[i - 1], anchors[i]];
  return s0 + ((s1 - s0) * (x - x0)) / (x1 - x0);
}

export const CLAUDE_SCORES = ['vocabulary', 'content', 'focus', 'structure'] as const;
export type ClaudeScore = (typeof CLAUDE_SCORES)[number];
/** Whole numbers 1–10. Voice needs pitch, eye contact the camera. */
export interface CalculatedScores {
  delivery: number;
  voice?: number;
  eyeContact?: number;
}
/** scores_json: the calculated part with the local report, Claude's part once coaching succeeds, overall when all are there. */
export interface Scores extends CalculatedScores, Partial<Record<ClaudeScore, number>> {
  scoringVersion: number;
  /** One decimal; absent while Claude's scores are missing ("needs Claude"). */
  overall?: number;
}

/** Mid-sentence pauses of 1 s or more, the ones the report counts as hesitations. */
export const hesitations = (m: Pick<ReportMetrics, 'pauses'>) => m.pauses?.pauses.filter((p) => p.kind === 'hesitation' || p.kind === 'long-hesitation').length;

/** Delivery = the mean of pace, fillers and hesitations (without pauses when the signal failed). */
export function calculatedScores(m: ReportMetrics): CalculatedScores {
  const perMin = (n: number) => n / (m.durationMs / 60_000);
  const n = hesitations(m);
  const delivery = [fromAnchors(m.pace.wpm, ANCHORS.pace), fromAnchors(m.fillers.perMin, ANCHORS.fillersPerMin)];
  if (n !== undefined) delivery.push(fromAnchors(perMin(n), ANCHORS.hesitationsPerMin));
  return {
    delivery: Math.round(delivery.reduce((a, b) => a + b) / delivery.length),
    ...(m.pitch && { voice: Math.round(fromAnchors(m.pitch.sdSt, ANCHORS.pitchSdSt)) }),
    ...(m.face && { eyeContact: Math.round(fromAnchors(m.face.eyeContactPct, ANCHORS.eyeContactPct)) }),
  };
}

const WEIGHTS = { delivery: 25, content: 20, vocabulary: 15, focus: 15, structure: 15, voice: 10 } as const;
const EYE_SHARE = 0.1;

/** The weighted mean, one decimal. Eye contact (camera on) takes 10 % and the rest scale down to fit; a missing voice score drops out. */
export function overallScore(s: Omit<Scores, 'scoringVersion' | 'overall'>): number | undefined {
  if (CLAUDE_SCORES.some((k) => s[k] === undefined)) return undefined;
  const parts = Object.entries(WEIGHTS).flatMap(([k, w]) => (s[k as keyof typeof WEIGHTS] === undefined ? [] : [[w, s[k as keyof typeof WEIGHTS]!]]));
  const rest = parts.reduce((a, [w, v]) => a + w * v, 0) / parts.reduce((a, [w]) => a + w, 0);
  const overall = s.eyeContact === undefined ? rest : (1 - EYE_SHARE) * rest + EYE_SHARE * s.eyeContact;
  return Math.round(overall * 10 + 1e-9) / 10; // the epsilon keeps 66.85 from flooring to 6.6 in floating point
}

/** Every score for one speech: calculated from its metrics, Claude's from coach-v2 ratings when there are any. */
export function scoresFor(m: ReportMetrics, ratings?: Record<ClaudeScore, { score: number }> | null): Scores {
  const claude = ratings ? Object.fromEntries(CLAUDE_SCORES.map((k) => [k, ratings[k].score])) : {};
  const parts = { ...calculatedScores(m), ...claude };
  const overall = overallScore(parts);
  return { scoringVersion: SCORING_VERSION, ...parts, ...(overall !== undefined && { overall }) };
}
