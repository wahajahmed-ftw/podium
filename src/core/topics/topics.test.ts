import { describe, expect, it } from 'vitest';
import { CATEGORIES, MIX_CATEGORIES, pickTopic, searchUrl, topicById, topicPool, TOPICS, type Topic } from './topics';

const topic = (id: string): Topic => ({ id, text: id, category: 'general', difficulty: 1, modes: ['off-the-cuff'], talkingPoints: ['a', 'b', 'c'], framework: 'prep' });
const POOL = ['a', 'b', 'c', 'd'].map(topic);
const ids = (ts: Topic[]) => ts.map((t) => t.id);
const ALWAYS = [0, 0.3, 0.6, 0.999]; // random() values that pick each end of the list and the middle

describe('content/topics.json', () => {
  it('has no duplicate ids', () => {
    expect(new Set(ids(TOPICS)).size).toBe(TOPICS.length);
  });
  it('has at least 10 off-the-cuff topics in every category and 30 deep-research concepts', () => {
    for (const category of CATEGORIES) expect(topicPool('off-the-cuff', category).length, category).toBeGreaterThanOrEqual(10);
    expect(topicPool('deep-research', 'mix').length).toBeGreaterThanOrEqual(30);
  });
  it('Mix draws from every category except Tech & AI', () => {
    const mix = new Set(topicPool('off-the-cuff', 'mix').map((t) => t.category));
    expect(mix.has('tech-ai')).toBe(false);
    expect([...mix].sort()).toEqual([...MIX_CATEGORIES].sort());
    expect(MIX_CATEGORIES).toHaveLength(CATEGORIES.length - 1);
  });
  it('a chosen category gives only that category, and Tech & AI appears only when chosen', () => {
    for (const category of CATEGORIES) expect(new Set(topicPool('off-the-cuff', category).map((t) => t.category))).toEqual(new Set([category]));
  });
  it('deep research ignores the category and gives only concepts', () => {
    expect(topicPool('deep-research', 'tech-ai')).toEqual(topicPool('deep-research', 'mix'));
    expect(topicPool('deep-research', 'mix').every((t) => t.modes.includes('deep-research') && !CATEGORIES.includes(t.category as never))).toBe(true);
  });
  it('every topic is reachable from some mode and category', () => {
    const reachable = new Set([...CATEGORIES.flatMap((c) => ids(topicPool('off-the-cuff', c))), ...ids(topicPool('deep-research', 'mix'))]);
    expect(TOPICS.filter((t) => !reachable.has(t.id)).map((t) => t.id)).toEqual([]);
  });
  it('every concept starts with its name before a colon, which is what the search buttons look up', () => {
    for (const t of topicPool('deep-research', 'mix')) expect(t.text, t.id).toMatch(/^[^:?]{3,60}: \S.*\?$/);
  });
});

describe('pickTopic', () => {
  it('never picks a topic used in the window, or the one being re-spun', () => {
    for (const r of ALWAYS) expect(pickTopic(POOL, ['a', 'c'], 'b', () => r).id).toBe('d');
  });
  it('picks across the whole fresh pool', () => {
    expect(new Set(ALWAYS.map((r) => pickTopic(POOL, [], undefined, () => r).id))).toEqual(new Set(['a', 'b', 'c', 'd']));
  });
  it('when every topic was used lately, falls back to the one used longest ago', () => {
    // newest first: d is the most recent, c the oldest use (b and a were used again later)
    for (const r of ALWAYS) expect(pickTopic(POOL, ['d', 'b', 'a', 'b', 'c', 'a'], undefined, () => r).id).toBe('c');
  });
  it('the fallback still avoids the topic being re-spun when there is another', () => {
    expect(pickTopic(POOL, ['d', 'b', 'a', 'c'], 'c').id).toBe('a');
    expect(pickTopic([topic('only')], ['only'], 'only').id).toBe('only');
  });
});

describe('searchUrl', () => {
  const concept = topicById('concept-prisoners-dilemma')!;
  it.each([
    ['wikipedia', 'en.wikipedia.org', '/w/index.php', 'search'],
    ['scholar', 'scholar.google.com', '/scholar', 'q'],
  ] as const)('%s: https on its fixed host, the concept name as the only query', (engine, host, pathname, param) => {
    const url = new URL(searchUrl(engine, concept));
    expect([url.protocol, url.host, url.pathname]).toEqual(['https:', host, pathname]);
    expect([...url.searchParams]).toEqual([[param, "The prisoner's dilemma"]]);
  });
  it('encodes text so it cannot add parameters, change the path or the host', () => {
    const evil = { ...concept, text: 'a&b=c #x/../@evil.com?d é: rest?' };
    for (const engine of ['wikipedia', 'scholar'] as const) {
      const url = new URL(searchUrl(engine, evil));
      expect(url.host).not.toContain('evil');
      expect(url.hash).toBe('');
      expect([...url.searchParams.values()]).toEqual(['a&b=c #x/../@evil.com?d é']);
    }
  });
});
