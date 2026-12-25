import { z } from 'zod';
import content from '../../../content/topics.json';

/** The two practice modes. Lengths are whole minutes, in seconds. */
export const MODE_IDS = ['off-the-cuff', 'deep-research'] as const;
export type ModeId = (typeof MODE_IDS)[number];
interface Range {
  defaultSecs: number;
  minSecs: number;
  maxSecs: number;
}
export interface ModeDef {
  id: ModeId;
  label: string;
  prepPolicy: { kind: 'none' } | ({ kind: 'timer' } & Range);
  speechPolicy: Range;
}
const SPEECH: Range = { defaultSecs: 60, minSecs: 60, maxSecs: 600 };
export const MODES: Record<ModeId, ModeDef> = {
  'off-the-cuff': { id: 'off-the-cuff', label: 'Off the cuff', prepPolicy: { kind: 'none' }, speechPolicy: SPEECH },
  'deep-research': { id: 'deep-research', label: 'Deep research', prepPolicy: { kind: 'timer', defaultSecs: 600, minSecs: 60, maxSecs: 3600 }, speechPolicy: SPEECH },
};
export const RESEARCH = MODES['deep-research'].prepPolicy as { kind: 'timer' } & Range;

/** Off-the-cuff categories (inspired by unprompted.cool), in dropdown order. */
export const CATEGORY_LABELS = {
  general: 'General',
  'personal-finance': 'Personal finance',
  entrepreneurship: 'Entrepreneurship',
  startups: 'Startups',
  'tech-ai': 'Tech & AI',
  fitness: 'Fitness',
  nutrition: 'Nutrition',
  productivity: 'Productivity',
  history: 'History',
  literature: 'Literature',
} as const;
export type Category = keyof typeof CATEGORY_LABELS;
export const CATEGORIES = Object.keys(CATEGORY_LABELS) as Category[];
/** Mix: every category except Tech & AI, which appears only when chosen. */
export const MIX_CATEGORIES: Category[] = CATEGORIES.filter((c) => c !== 'tech-ai');
export const CategoryChoice = z.enum(['mix', ...CATEGORIES]);
export type CategoryChoice = z.infer<typeof CategoryChoice>;

/** Deep-research concept areas. */
const CONCEPT_LABELS = { psychology: 'Psychology', 'behavioural-economics': 'Behavioural economics', 'game-theory': 'Game theory', statistics: 'Statistics' } as const;
export const categoryLabel = (c: Topic['category']): string => ({ ...CATEGORY_LABELS, ...CONCEPT_LABELS })[c];

/** Cues shown one per third of the speech, and on the spin screen as the structure to try. */
export const FRAMEWORK_CUES = {
  whatSoWhatNowWhat: ['What?', 'So what?', 'Now what?'],
  prep: ['Point', 'Reason and example', 'Point again'],
  problemSolution: ['Problem', 'Solution', 'Benefit'],
} as const;

const TopicSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,100}$/),
  text: z.string().min(10).max(200),
  category: z.enum([...CATEGORIES, ...(Object.keys(CONCEPT_LABELS) as (keyof typeof CONCEPT_LABELS)[])]),
  difficulty: z.literal([1, 2, 3]),
  modes: z.array(z.enum(MODE_IDS)).min(1),
  talkingPoints: z.tuple([z.string().min(3), z.string().min(3), z.string().min(3)]),
  framework: z.enum(Object.keys(FRAMEWORK_CUES) as (keyof typeof FRAMEWORK_CUES)[]),
});
export type Topic = z.infer<typeof TopicSchema>;

/** Our own writing, checked at load. */
export const TOPICS: Topic[] = z.array(TopicSchema).parse(content);
const BY_ID = new Map(TOPICS.map((t) => [t.id, t]));
export const topicById = (id: string): Topic | undefined => BY_ID.get(id);

// Sessions recorded by early versions used this one placeholder.
const LEGACY: Record<string, string> = { placeholder: 'Describe a tool you use every day, and why it works for you.' };
export const topicTitle = (id: string): string => topicById(id)?.text ?? LEGACY[id] ?? id;

/** The topics a spin may land on. Deep research always draws from the concepts, whatever the category. */
export function topicPool(mode: ModeId, category: CategoryChoice): Topic[] {
  return TOPICS.filter(
    (t) => t.modes.includes(mode) && (mode === 'deep-research' || (category === 'mix' ? MIX_CATEGORIES.includes(t.category as Category) : t.category === category)),
  );
}

/**
 * A random topic not in `recent` (topic ids of the last sessions, newest first) and not `skip` (the one being re-spun).
 * When everything was used lately, the least recently used instead of failing.
 */
export function pickTopic(pool: Topic[], recent: string[], skip?: string, random = Math.random): Topic {
  const others = pool.length > 1 ? pool.filter((t) => t.id !== skip) : pool;
  const fresh = others.filter((t) => !recent.includes(t.id));
  if (fresh.length) return fresh[Math.floor(random() * fresh.length)];
  return others.reduce((a, b) => (recent.indexOf(b.id) > recent.indexOf(a.id) ? b : a));
}

/** The search buttons' fixed templates. Concepts read "Name: question?"; the name is the query. */
export function searchUrl(engine: 'wikipedia' | 'scholar', topic: Topic): string {
  const query = encodeURIComponent(topic.text.split(':')[0]);
  return engine === 'wikipedia' ? `https://en.wikipedia.org/w/index.php?search=${query}` : `https://scholar.google.com/scholar?q=${query}`;
}
