import { z } from 'zod';
import type { LocalReport, ReportMetrics } from '../local-report/local-report';
import { SENTENCE_END } from '../pauses/pauses';

/** Tier 2. The prompt version, model and effort are part of the coach cache key. */
export const PROMPT_VERSION = 'coach-v2'; // v2: ratings out of 10 replace the 1–5 scores
export const MODEL = 'claude-sonnet-5-5'; // pinned, never "latest"
export const EFFORT = 'medium';
const MAX_RANGE_WORDS = 40;

interface TimedWord {
  id: number;
  text: string;
  startMs: number;
  endMs: number;
}

export const SYSTEM_PROMPT = `You are a speaking coach for one learner who practises short spoken talks. Be honest, warm and specific. No flattery.

The user message is JSON describing one speech:
- "words": the transcript, one word per line as "id|startSeconds|text". Bracketed words like [um] are fillers the transcriber heard.
- "fillerIds": words already counted as fillers or repetitions (um, uh, "the the").
- "contextFillerCandidateIds": words that may be fillers depending on context ("like", "you know", "I mean", "basically", "literally", "actually", "kind of", "sort of", "so" opening a sentence, "right?").
- "pauses", "metrics" and "timing": measured on the learner's Mac. "localReport": the app's own rule-based feedback.

Rules:
1. The metrics are measured. Do not recompute or contradict them. If the evidence for a point is weak, say less.
2. Every claim cites words by startWordId and endWordId from the transcript: the ids of the first and last word quoted (inclusive, at most 40 words). When a field asks for "original", copy exactly the words from startWordId to endWordId, no more and no fewer. Never give times; the app derives them from the word ids.
3. Describe observable behaviour only: words, pace, pauses, pitch, structure. Never infer emotions, confidence or nerves.
4. Give one strength first, then at most 3 fixes, each with a concrete "tryThis" they can do on their next attempt. Order fixes by how much they would improve the talk. Pick one nextFocus key from the enum, with a short drill.
5. contextFillerIds: return the candidate ids that are fillers here. Leave out the ones that carry meaning ("I like dashboards", "so that it works").
6. vocabulary: up to 5 weak or vague phrases with up to 3 sharper replacements each, in their own register. No corporate jargon.
7. rewrite: one sentence of theirs, rewritten the way they would say it on a good day. Prefer the close or the weakest sentence.
8. structure: judge the opening, body and close against the topic (does it state a point, support it, and land it).
9. Off the cuff mode: judge clarity under pressure, not polish. checkThis: null unless they stated a fact worth checking.
10. summary: two sentences at most.
11. Write in plain British English, second person ("you").
12. ratings: score vocabulary, content, focus and structure as whole numbers from 1 to 10 against the rubric below, using the whole range. Judge what they said, not how it sounded: the app scores delivery itself. "why": one sentence of at most 160 characters naming what in their words earned the score.

Rubric (3, 6 and 9 are the anchors; score between them when a talk sits between):
- vocabulary (word choice and maturity). 3: vague or repeated words ("really", "a lot", "stuff", "things"), casual where precision was needed. 6: clear, plain words with a few vague or repeated ones. 9: precise, varied and mature words that fit the topic, no vague placeholders.
- content (the points made and how strong they are). 3: no clear point, or claims with no support. 6: a clear point with some support, but thin or generic examples. 9: a clear, thoughtful point backed by specific examples or reasons, and why it matters.
- focus (staying on the topic). 3: drifts away from the topic for much of the talk. 6: on topic overall, with a tangent or some padding. 9: every sentence serves the topic.
- structure (opening, flow, close). 3: no clear opening or close, ideas in no particular order. 6: a recognisable opening and body, but weak links between points or a close that trails off. 9: states the point early, builds in a clear order and lands a close that returns to the point.`;

export const FOCUS_KEYS = [
  'too_short', 'slow_start', 'hesitation', 'fillers', 'pace_fast', 'pace_slow',
  'monotone', 'eye_contact', 'framing', 'weak_close', 'structure', 'vocabulary', 'rambling', 'off_topic',
] as const;

// The ids name the $defs in the JSON schema claude gets; zod is the one source for both it and main's re-validation.
const Range = z.strictObject({ startWordId: z.int().min(0), endWordId: z.int().min(0) }).meta({ id: 'range' });
const Evidence = z.array(Range).min(1).max(3);
const FocusKey = z.enum(FOCUS_KEYS).meta({ id: 'focusKey' });
const Point = z.strictObject({ title: z.string(), detail: z.string(), evidence: Evidence }).meta({ id: 'point' });
const Fix = z.strictObject({ key: FocusKey, title: z.string(), detail: z.string(), evidence: Evidence, tryThis: z.string() }).meta({ id: 'fix' });
const Rating = z.enum(['strong', 'ok', 'weak', 'missing']).meta({ id: 'rating' });
const Rated = z.strictObject({ score: z.int().min(1).max(10), why: z.string().max(160) }).meta({ id: 'rated' });
const Vocabulary = z.strictObject({ range: Range, original: z.string(), better: z.array(z.string()).max(3), why: z.string() });
const Rewrite = z.strictObject({ range: Range, original: z.string(), rewritten: z.string() });

/** Claude's answer, as `--json-schema` asks for it. */
export const Feedback = z.strictObject({
  summary: z.string().max(300),
  strength: Point,
  fixes: z.array(Fix).max(3),
  contextFillerIds: z.array(z.int().min(0)),
  vocabulary: z.array(Vocabulary).max(5),
  rewrite: Rewrite,
  structure: z.strictObject({ opening: Rating, body: Rating, close: Rating, note: z.string() }),
  checkThis: z.string().nullable().optional(),
  nextFocus: z.strictObject({ key: FocusKey, drill: z.string() }),
  ratings: z.strictObject({ vocabulary: Rated, content: Rated, focus: Rated, structure: Rated }),
});
export type Feedback = z.infer<typeof Feedback>;
/** What `--json-schema` gets: $defs + $ref, additionalProperties false on every object, no allOf (verified forms). */
export const FEEDBACK_SCHEMA: string = JSON.stringify({ ...z.toJSONSchema(Feedback), $schema: undefined });

/** feedback.json after post-validation: what failed is gone; a dropped strength or rewrite is null (the UI falls back). */
export type CoachFeedback = Omit<Feedback, 'strength' | 'rewrite'> & { strength: Feedback['strength'] | null; rewrite: Feedback['rewrite'] | null };

/** Lowercase words only, so "Ask." matches "ask" and "[um]" matches "um". */
const normalise = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const bare = (text: string) => normalise(text).replace(/ /g, '');

/**
 * Context-sensitive filler candidates: words that are fillers only in some places; Claude decides which.
 * Each is the id of the phrase's first word, with the phrase.
 */
export function contextFillerCandidates(words: { id: number; text: string }[]): { id: number; phrase: string }[] {
  const out: { id: number; phrase: string }[] = [];
  words.forEach((w, i) => {
    const [token, next, after] = [bare(w.text), bare(words[i + 1]?.text ?? ''), bare(words[i + 2]?.text ?? '')];
    const sentenceStart = i === 0 || SENTENCE_END.test(words[i - 1].text.trim());
    const two = `${token} ${next}`;
    if (two === 'you know' && !['what', 'how', 'why'].includes(after)) out.push({ id: w.id, phrase: two });
    else if (['i mean', 'kind of', 'sort of'].includes(two)) out.push({ id: w.id, phrase: two });
    else if (['like', 'basically', 'literally', 'actually'].includes(token)) out.push({ id: w.id, phrase: token });
    else if (token === 'so' && sentenceStart) out.push({ id: w.id, phrase: token });
    else if (token === 'right' && w.text.includes('?')) out.push({ id: w.id, phrase: 'right?' });
  });
  return out;
}

/** The exact text sent to claude as the prompt and saved as claude-input.json. Text only: no notes, media or paths. */
export function coachPayload(input: { mode: string; topic: string; speechSecs: number; words: TimedWord[]; metrics: ReportMetrics; localReport: LocalReport }): string {
  const { mode, topic, speechSecs, words, metrics: m, localReport } = input;
  const secs = (ms: number) => Math.round(ms / 100) / 10;
  return JSON.stringify(
    {
      promptVersion: PROMPT_VERSION,
      mode,
      topic: { text: topic },
      timing: { allowedSecs: speechSecs, spokeSecs: secs(m.durationMs), firstWordSecs: m.pace.firstWordMs === null ? null : secs(m.pace.firstWordMs) },
      words: words.map((w) => `${w.id}|${(w.startMs / 1000).toFixed(2)}|${w.text}`).join('\n'),
      fillerIds: m.fillers.hits.map((h) => h.wordId),
      contextFillerCandidateIds: contextFillerCandidates(words).map((c) => c.id),
      pauses: (m.pauses?.pauses ?? []).filter((p) => p.kind !== 'natural').map((p) => ({ afterWordId: p.afterWordId, secs: secs(p.endMs - p.startMs), kind: p.kind })),
      metrics: {
        wpm: Math.round(m.pace.wpm),
        wpmBand: m.pace.band,
        fillersPerMin: Math.round(m.fillers.perMin * 10) / 10,
        fillersBand: m.fillers.band,
        pitchSdSt: m.pitch && Math.round(m.pitch.sdSt * 10) / 10,
        pitchBand: m.pitch?.band ?? null,
        flatStretches: (m.pitch?.flatStretches ?? []).map((s) => [secs(s.startMs), secs(s.endMs)]),
        hesitationClusters: (m.pauses?.clusters ?? []).map((c) => [secs(c.startMs), secs(c.endMs)]),
        // Camera on only: a text summary of the face measures, never frames, images or landmarks. Absent when off.
        ...(m.face && {
          eyeContactPct: m.face.eyeContactPct,
          eyeContactBand: m.face.eyeContactBand,
          lookAways: m.face.lookAways.length,
          lookAwaysDuringPauses: m.face.lookAways.filter((l) => l.duringPause).length,
          lookAwayTimes: m.face.lookAways.map((l) => [secs(l.startMs), secs(l.endMs)]),
          headMovement: m.face.headMovement?.band ?? null,
          expressiveness: m.face.expressiveness?.band ?? null,
          framing: m.face.framing,
          smiles: m.face.smiles.length,
        }),
      },
      localReport: { strength: localReport.strength, fixes: localReport.fixes, nextFocus: localReport.nextFocus },
    },
    null,
    2,
  );
}

/**
 * The trust boundary: every range must name real words (start ≤ end, at most 40), every "original" must be
 * those words, and confirmed fillers must be candidates. A failing item is dropped, with why, never shown.
 */
export function validateFeedback(raw: Feedback, words: { id: number; text: string }[]): { feedback: CoachFeedback; dropped: string[] } {
  const at = new Map(words.map((w, i) => [w.id, i]));
  const dropped: string[] = [];
  const badRange = ({ startWordId: s, endWordId: e }: z.infer<typeof Range>) => {
    const [i, j] = [at.get(s), at.get(e)];
    if (i === undefined || j === undefined) return `word ids ${s}–${e} are not in the transcript`;
    if (i > j) return `range ${s}–${e} runs backwards`;
    if (j - i + 1 > MAX_RANGE_WORDS) return `range ${s}–${e} is over ${MAX_RANGE_WORDS} words`;
  };
  const quoted = (r: z.infer<typeof Range>) => normalise(words.slice(at.get(r.startWordId), at.get(r.endWordId)! + 1).map((w) => w.text).join(' '));
  const keep = (what: string, ranges: z.infer<typeof Range>[], original?: string): boolean => {
    const why = ranges.map(badRange).find(Boolean) ?? (original !== undefined && quoted(ranges[0]) !== normalise(original) ? `"${original}" is not what words ${ranges[0].startWordId}–${ranges[0].endWordId} say` : undefined);
    if (why) dropped.push(`${what}: ${why}`);
    return !why;
  };
  const candidates = new Set(contextFillerCandidates(words).map((c) => c.id));
  const fillers = [...new Set(raw.contextFillerIds)];
  for (const id of fillers.filter((id) => !candidates.has(id))) dropped.push(`context filler ${id}: not a candidate`);
  return {
    feedback: {
      ...raw,
      strength: keep('strength', raw.strength.evidence) ? raw.strength : null,
      fixes: raw.fixes.filter((f, i) => keep(`fix ${i + 1}`, f.evidence)),
      contextFillerIds: fillers.filter((id) => candidates.has(id)),
      vocabulary: raw.vocabulary.filter((v, i) => keep(`vocabulary ${i + 1}`, [v.range], v.original)),
      rewrite: keep('rewrite', [raw.rewrite.range], raw.rewrite.original) ? raw.rewrite : null,
    },
    dropped,
  };
}
