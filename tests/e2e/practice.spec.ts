import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { topicPool } from '../../src/core/topics/topics';
import { fakeClaude, type FakeClaudeFixture } from '../fakes/fake-claude-wrapper';

/** A synthetic mic: 2 s of a 440 Hz tone, 48 kHz mono 16-bit PCM (Chromium loops it). Never a real voice. */
function sineWav(file: string): void {
  const rate = 48_000;
  const samples = rate * 2;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  writeFileSync(file, wav);
}

/** A synthetic camera: 1 s of ffmpeg's test pattern, 640×480 at 15 fps (Chromium loops it). Never a real face. */
const testPatternY4m = (file: string) =>
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=15', '-t', '1', '-pix_fmt', 'yuv420p', '-y', file]);

const FAKE_SIDECAR = path.join(__dirname, '..', 'fakes', 'fake-sidecar.mjs');

/** The app with the fake mic, the fake sidecar (no model) and a fake claude printing `claude`'s fixture; `sidecarEnv` tunes the sidecar. */
async function launch(sidecarEnv: Record<string, string>, claude: FakeClaudeFixture = 'good', claudeDelayMs = 0) {
  const userData = mkdtempSync(path.join(tmpdir(), 'coach-e2e-'));
  const wav = path.join(userData, 'sine.wav');
  sineWav(wav);
  const y4m = path.join(userData, 'pattern.y4m');
  testPatternY4m(y4m);
  const fake = fakeClaude(userData, claude, claudeDelayMs);
  // ELECTRON_RUN_AS_NODE leaks in from editor terminals (VS Code sets it) and would start plain Node instead of the app.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE')) as Record<string, string>;
  // --no-sandbox: Chromium's sandboxed audio service can't read the WAV and records silence. launch.spec keeps the sandbox checks.
  const app = await electron.launch({
    args: [
      '.', '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`, `--use-file-for-fake-video-capture=${y4m}`,
    ],
    // SPEAKING_COACH_FAKE_MEDIA: main never asks macOS (the fake devices need no permission; asking would show the real prompt).
    env: { ...env, SPEAKING_COACH_USER_DATA: userData, SPEAKING_COACH_FAKE_SIDECAR: FAKE_SIDECAR, SPEAKING_COACH_FAKE_MEDIA: '1', CLAUDE_BIN: fake.bin, ...sidecarEnv },
  });
  return { app, userData, claude: fake, page: await app.firstWindow() };
}

/** Home → spin (about 2.5 s) → the revealed topic's text. */
async function spinFrom(page: Page, mode: 'Off the cuff' | 'Deep research') {
  await page.getByRole('region', { name: mode }).getByRole('button', { name: 'Spin a topic' }).click();
  const card = page.getByRole('region', { name: 'Your topic' });
  await expect(card).toHaveAttribute('aria-busy', 'false', { timeout: 5_000 });
  return (await card.getByRole('heading', { level: 1 }).textContent())!;
}

async function speakAndStop(page: Page, { spin = true } = {}) {
  if (spin) {
    await spinFrom(page, 'Off the cuff');
    await page.getByRole('button', { name: 'Start speaking' }).click();
  }
  await expect(page.locator('.countdown')).toHaveText('3');
  await expect(page.getByRole('timer')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('timer')).toHaveText(/^0:56/, { timeout: 10_000 }); // 4 s in, so several 1 s chunks reached main
  await page.getByRole('button', { name: 'Stop early' }).click();
}

test('speech → processing → report: per-stage status, then strength, fixes and next focus quoting their words, the numbers and a transcript that replays', async () => {
  test.setTimeout(60_000);
  // Decoded as 60 s; transcription takes 1.5 s. Claude answers with a limit, so the local report is what stays.
  const { app, page, claude } = await launch({ FAKE_SIDECAR_DELAY_MS: '1500' }, 'limit', 1_000);
  try {
    await speakAndStop(page);
    // A failed coaching run must never show a full bar on its way to the fallback view.
    await page.evaluate(() => {
      const w = window as unknown as { fullBar: boolean; coachBar: boolean };
      [w.fullBar, w.coachBar] = [false, false];
      new MutationObserver(() => {
        w.coachBar ||= !!document.querySelector('[role="progressbar"]');
        w.fullBar ||= !!document.querySelector('[role="progressbar"][aria-valuenow="100"]');
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await expect(page.getByRole('heading', { name: 'Listening back to your speech' })).toBeVisible();
    const stages = page.locator('.stage-list li');
    // signal runs alongside transcription, so it is done while transcription is still working
    await expect(stages).toHaveText([
      /Saving the recording\s*done/,
      /Extracting audio\s*done/,
      /Transcribing every word, ums included\s*running/,
      /Measuring pauses and pitch\s*done/,
      /Counting fillers and pace\s*waiting/,
      /Building your report\s*waiting/,
      /Coaching from Claude\s*waiting/,
    ]);

    // The local report for the fake transcript (tests/fixtures/dashboards-flag, expected-local-report.json).
    const strength = page.getByRole('region', { name: 'What worked' });
    await expect(strength).toContainText('A quick start.', { timeout: 10_000 });
    await expect(strength.locator('blockquote')).toHaveText('“So dashboards [um] hide the question you forgot to ask.”0:00');
    const fixes = page.getByRole('region', { name: 'Three things to fix' });
    await expect(fixes.getByRole('heading', { level: 3 })).toHaveText(['1. Hesitation mid-sentence', '2. Too many fillers', '3. Flat voice']);
    await expect(fixes.locator('blockquote').first()).toHaveText('“I I think we should, [um]”0:12');
    await expect(page.getByRole('region', { name: 'Next focus' })).toHaveText('Next focusFinish each sentence before you pause.Retry this topic');
    // Claude hit its limit: the measured scores, no overall, and the app's own strength and fixes, tagged as such.
    const scorecard = page.getByRole('region', { name: 'Scorecard' });
    await expect(scorecard).toContainText('—/ 10Needs Claude');
    await expect(scorecard.getByRole('listitem')).toHaveText([/^Delivery5 \/ 10Pace 91 wpm, slow; fillers 6\.0 \/ min; 1 mid-sentence stall\.measured$/, /^Voice5 \/ 10Pitch flat 1\.9 st/, 'Overall, Vocabulary, Content, Focus, Structure need Claude']);
    await expect(strength).toContainText('From the app’s measurements');

    // The fake transcript (tests/fixtures/dashboards-flag) has 6 fillers in 60 s.
    await expect(page.locator('.metric', { hasText: 'Fillers' })).toContainText('Fillers 6.0/min ● flag');
    // Pace, pauses and pitch from the fixture transcript and its synthetic signal (tests/fixtures/dashboards-flag).
    await expect(page.locator('.metric', { hasText: 'Pace' })).toContainText('Pace 91 wpm ● ok');
    await expect(page.locator('.metric', { hasText: 'Long pauses' })).toContainText('Long pauses 1 ·');
    await expect(page.locator('.metric', { hasText: 'Pitch variation' })).toContainText('Pitch variation 1.9 st ● flat');
    await expect(page.locator('.transcript mark')).toHaveText(['[um]', 'the', '[uh]', 'I', '[um]', 'Hmm,']);
    // Camera off (the first-run default): no camera section.
    await expect(page.locator('.metric', { hasText: /Eye contact|Head movement/ })).toHaveCount(0);
    await expect(page.getByText('Facing the camera')).toHaveCount(0);

    // Where the seek landed (playback moves on right after, so read it at the seeked event).
    const seeked = page.locator('audio').evaluate(
      (a: HTMLAudioElement) => new Promise<number>((resolve) => a.addEventListener('seeked', () => resolve(a.currentTime), { once: true })),
    );
    await page.locator('.transcript .word', { hasText: 'dashboards' }).click();
    expect(await seeked).toBeCloseTo(0.78, 2); // "dashboards" starts at 780 ms in the fixture

    const seekedMoment = page.locator('audio').evaluate(
      (a: HTMLAudioElement) => new Promise<number>((resolve) => a.addEventListener('seeked', () => resolve(a.currentTime), { once: true })),
    );
    await fixes.locator('article', { hasText: 'Flat voice' }).getByRole('button', { name: 'Play from 0:19' }).click();
    expect(await seekedMoment).toBeCloseTo(19.08, 2); // the flat stretch's first word, "Then", starts at 19 080 ms

    // Coaching hit the limit: the fallback view says why, the local report stays, and nothing retries until they ask.
    const status = page.getByRole('status', { name: 'Coaching status' });
    await expect(status).toHaveText('Claude couldn’t coach this one: usage limit reached. 5-hour limit reached ∙ resets 3pm (Europe/London)Re-run coaching');
    await expect(page.getByRole('region', { name: 'Sharper words' })).toHaveCount(0);
    const bar = await page.evaluate(() => {
      const w = window as unknown as { fullBar: boolean; coachBar: boolean };
      return { coachBar: w.coachBar, fullBar: w.fullBar };
    });
    expect(bar).toEqual({ coachBar: true, fullBar: false }); // the bar showed, and never filled
    await expect(strength).toContainText('A quick start.');
    await page.waitForTimeout(1_000);
    expect(claude.runs()).toHaveLength(1);
    await status.getByRole('button', { name: 'Re-run coaching' }).click();
    await expect.poll(() => claude.runs().length).toBe(2);
    await expect(status).toContainText('usage limit reached');
  } finally {
    await app.close();
  }
});

test('Processing waits on the coaching bar, then the full report opens at once: scores, Claude’s strength and fixes, sharper words, context fillers, and what was sent', async () => {
  test.setTimeout(60_000);
  const { app, page, claude } = await launch({}, 'good', 3_000); // Claude answers 3 s after it is asked
  try {
    await speakAndStop(page);
    // The analysis is done but Claude is still coaching: Processing stays, with the bar on its last step.
    const step = page.locator('.stage-list li.coach-step');
    await expect(step).toContainText('Coaching from Claude', { timeout: 10_000 });
    await expect(step).toContainText('running');
    await expect(step.getByRole('progressbar', { name: 'Claude’s review of your speech' })).toBeVisible();
    await expect(step).toContainText('Usually about 20 s'); // no successful run yet: the default
    await expect(step.getByRole('button', { name: 'Skip, show measurements now' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'What worked' })).toHaveCount(0);

    // tests/fixtures/claude/good.json, checked against the fake transcript (tests/fixtures/dashboards-flag).
    const coaching = page.getByRole('region', { name: 'Sharper words' });
    await expect(coaching.getByText('Coaching by Claude')).toBeVisible({ timeout: 10_000 });
    // Everything arrived in one render: the scorecard is complete and nothing is the app's template text.
    const scorecard = page.getByRole('region', { name: 'Scorecard' });
    await expect(scorecard).toContainText('5.5/ 10Weighted across all six scores');
    await expect(scorecard.getByRole('listitem')).toHaveText([/^Delivery5/, /^Voice5/, /^Vocabulary4 \/ 10Leans on vague verdicts/, /^Content6/, /^Focus8/, /^Structure5/]);
    await expect(page.getByText('From the app’s measurements')).toHaveCount(0);
    await expect(page.getByRole('status', { name: 'Coaching status' })).toHaveCount(0);
    await expect(coaching.locator('.upgrades li')).toHaveText(['umbrella metrics are the worstcatch-all metrics hide the mostorblended scores mislead most']);
    await expect(coaching.locator('.rewrite')).toHaveText('Rewrite“That is my point.”“So start from the decision, not the dashboard.”');
    await expect(page.getByRole('region', { name: 'What worked' })).toContainText('A clear opening claim.');
    const fixes = page.getByRole('region', { name: 'Two things to fix' });
    await expect(fixes.getByRole('heading', { level: 3 })).toHaveText(['1. Stalling before the main point', '2. A close that announces instead of lands']);
    await expect(page.getByRole('region', { name: 'Next focus' })).toContainText('Say your main sentence once silently');
    // Context fillers are counted apart: the headline count stays 6 um/uh and repeats.
    await expect(page.getByText('+1 context filler (“so”) confirmed by Claude, counted separately.')).toBeVisible();
    await expect(page.locator('.metric', { hasText: 'Fillers' })).toContainText('Fillers 6.0/min');

    await coaching.getByText('See exactly what was sent to Claude').click();
    const sent = await coaching.locator('pre').textContent();
    expect(sent).toBe(claude.runs()[0].args![1]);
    expect(JSON.parse(sent!)).toMatchObject({ promptVersion: 'coach-v2', topic: { text: expect.any(String) } });
    await expect(coaching.getByRole('button', { name: /coaching/ })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('record a speech with the fake mic, stop early, find it in History, replay it and delete it', async () => {
  test.setTimeout(60_000);
  const { app, userData, page, claude } = await launch({ FAKE_SIDECAR_DURATION_MS: '4000' }); // decoded as 4 s: too short
  try {
    await speakAndStop(page);
    await expect(page.getByText('Too short to analyse')).toBeVisible({ timeout: 10_000 });
    expect(claude.runs()).toEqual([]); // nothing to coach
    await page.getByRole('button', { name: 'History' }).click();

    // Saved and listed, flagged too short (well under 15 s).
    await expect(page.getByRole('heading', { name: 'Your progress' })).toBeVisible();
    const rows = page.locator('.history-table tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Off the cuff');
    await expect(rows).toContainText('Too short to analyse');

    // On disk: one session folder holding a WebM (EBML magic) and the decoded audio, and no leftover part file.
    const [id] = readdirSync(path.join(userData, 'sessions'));
    const dir = path.join(userData, 'sessions', id);
    // Camera off: no face-frames.json, and the WebM has an Opus track and no video track.
    expect(readdirSync(dir).sort()).toEqual(['audio.json', 'audio.wav', 'decode.key', 'local-report.json', 'localReport.key', 'recording.json', 'recording.webm']);
    const webm = readFileSync(path.join(dir, 'recording.webm'));
    expect(webm.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    expect([webm.includes('A_OPUS'), webm.includes('V_VP8')]).toEqual([true, false]);
    expect(webm.length).toBeGreaterThan(5_000); // 4 s of the tone; silence (a mic that never opened) compresses to ~1 KB

    // Replay through media:// loads the recording.
    const canPlay = await page.locator('audio').evaluate(
      (audio: HTMLAudioElement) =>
        new Promise<string>((resolve) => {
          audio.oncanplay = () => resolve('canplay');
          audio.onerror = () => resolve(`error ${audio.error?.code}`);
          audio.load();
        }),
    );
    expect(canPlay).toBe('canplay');

    // Delete removes the row and the folder.
    page.once('dialog', (d) => void d.accept());
    await rows.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('No speeches yet.')).toBeVisible();
    expect(existsSync(dir)).toBe(false);
  } finally {
    await app.close();
  }
});

test('retry a topic: attempt 2 compares itself with attempt 1, and History shows the attempt, trends, streak and Work on next; deleting the retry removes it', async () => {
  test.setTimeout(90_000);
  const { app, userData, page } = await launch({}, 'limit'); // Claude at its limit: the local report's next focus stays
  try {
    await speakAndStop(page);
    const nextFocus = page.getByRole('region', { name: 'Next focus' });
    await expect(nextFocus).toContainText('Finish each sentence before you pause.', { timeout: 15_000 });
    const topic = await page.getByRole('heading', { level: 1 }).textContent();
    await expect(nextFocus).not.toContainText('Attempt');

    // Same topic, same mode, straight to speaking.
    await nextFocus.getByRole('button', { name: 'Retry this topic' }).click();
    await speakAndStop(page, { spin: false });
    await expect(page.locator('.report .hint').first()).toContainText('· attempt 2', { timeout: 15_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(topic!);
    // The fake sidecar hears the same speech twice (tests/fixtures/dashboards-flag), so before and after match.
    await expect(nextFocus.locator('.attempt-compare')).toHaveText(
      /^Attempt 2 vs 1:\s*fillers 6\.0 → 6\.0 per min\s*pace 91 → 91 wpm\s*pitch variation 1\.9 → 1\.9 st$/,
    );

    await page.getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('heading', { name: 'Your progress' })).toBeVisible();
    await expect(page.locator('.streak')).toHaveText('1-day streak');
    await expect(page.getByText('Last 2 speeches', { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Fillers per minute' })).toContainText('6.0');
    await expect(page.getByRole('region', { name: 'Eye contact' })).toContainText('No camera speeches yet');
    await expect(page.getByRole('region', { name: 'Work on next' })).toContainText('Hesitation pauses mid-sentenceThe top fix in 2 of your last 2 speeches.');
    const rows = page.locator('.history-table tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('(attempt 2)');
    await expect(rows.first()).toContainText('Hesitation pauses mid-sentence');
    await expect(rows.first()).toContainText(/^Today \d\d:\d\d/);

    // Deleting the retry: its row and folder go, and the progress above follows.
    expect(readdirSync(path.join(userData, 'sessions'))).toHaveLength(2);
    page.once('dialog', (d) => void d.accept());
    await rows.first().getByRole('button', { name: 'Delete' }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).not.toContainText('attempt');
    await expect(page.getByText('Last 1 speech', { exact: true })).toBeVisible();
    expect(readdirSync(path.join(userData, 'sessions'))).toHaveLength(1);

    // Home has Work on next too; Practise now spins a topic.
    await page.getByRole('button', { name: 'Practice' }).click();
    const work = page.getByRole('region', { name: 'Work on next' });
    await expect(work).toContainText('The top fix in your last speech.');
    await work.getByRole('button', { name: 'Practise now' }).click();
    await expect(page.getByRole('region', { name: 'Your topic' })).toBeVisible();
  } finally {
    await app.close();
  }
});

const texts = (category: Parameters<typeof topicPool>[1], mode: Parameters<typeof topicPool>[0] = 'off-the-cuff') => topicPool(mode, category).map((t) => t.text);

test('the category dropdown limits the spin and is remembered; Re-spin gives another topic; the speech is on that topic', async () => {
  test.setTimeout(60_000);
  const { app, page, userData } = await launch({ FAKE_SIDECAR_DURATION_MS: '4000' });
  try {
    await expect(page.getByLabel('Topics from')).toHaveValue('mix');
    await page.getByLabel('Topics from').selectOption({ label: 'History' });
    const first = await spinFrom(page, 'Off the cuff');
    expect(texts('history')).toContain(first);
    await expect(page.getByRole('region', { name: 'Your topic' })).toContainText('History');
    await page.getByRole('button', { name: 'Re-spin' }).click();
    await expect(page.getByRole('region', { name: 'Your topic' })).toHaveAttribute('aria-busy', 'false', { timeout: 5_000 });
    const second = (await page.getByRole('region', { name: 'Your topic' }).getByRole('heading', { level: 1 }).textContent())!;
    expect(texts('history')).toContain(second);
    expect(second).not.toBe(first);

    // The spin screen's own dropdown switches the pool and spins again.
    await page.getByLabel('Topics from').selectOption({ label: 'Tech & AI' });
    await expect(page.getByRole('region', { name: 'Your topic' })).toHaveAttribute('aria-busy', 'false', { timeout: 5_000 });
    const tech = (await page.getByRole('region', { name: 'Your topic' }).getByRole('heading', { level: 1 }).textContent())!;
    expect(texts('tech-ai')).toContain(tech);
    expect(JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).category).toBe('tech-ai');

    await page.getByRole('button', { name: 'Start speaking' }).click();
    await expect(page.locator('.speaking .topic')).toHaveText(tech);
    await speakAndStop(page, { spin: false });
    await expect(page.getByRole('heading', { level: 1, name: tech })).toBeVisible({ timeout: 10_000 }); // the report's title
  } finally {
    await app.close();
  }
});

test('Deep research: lengths remembered, a concept, the research screen with timer, notes and search, then the speech, its report and a retry with fresh notes', async () => {
  test.setTimeout(60_000);
  const { app, page, userData } = await launch({}, 'limit');
  try {
    const deep = page.getByRole('region', { name: 'Deep research' });
    await deep.getByRole('button', { name: 'More research time' }).click();
    await deep.getByRole('button', { name: 'More speech length' }).click();
    await expect(deep.getByRole('status', { name: 'Research time' })).toHaveText('11:00');
    await expect(deep.getByRole('status', { name: 'Speech length' })).toHaveText('2:00');
    await expect.poll(() => JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8'))).toMatchObject({ researchSecs: 660, speechSecs: { 'deep-research': 120 } });

    // The category is for Off the cuff only: a deep-research spin is always a concept.
    await page.getByLabel('Topics from').selectOption({ label: 'Fitness' });
    await page.emulateMedia({ reducedMotion: 'reduce' }); // the reveal is instant, no reel
    await deep.getByRole('button', { name: 'Spin a topic' }).click();
    await expect(page.getByRole('region', { name: 'Your topic' })).toHaveAttribute('aria-busy', 'false', { timeout: 300 });
    await expect(page.locator('.reel-text')).toHaveCount(0);
    const topic = (await page.getByRole('region', { name: 'Your topic' }).getByRole('heading', { level: 1 }).textContent())!;
    expect(texts('mix', 'deep-research')).toContain(topic);
    await expect(page.getByLabel('Topics from')).toHaveCount(0);
    await expect(page.getByText('Deep research · research 11:00, then speak 2:00')).toBeVisible();
    await page.getByRole('button', { name: 'Start research' }).click();

    await expect(page.getByRole('heading', { level: 1, name: topic })).toBeVisible();
    await expect(page.getByRole('timer')).toContainText(/^1[01]:\d\d/);
    await page.getByRole('button', { name: 'Pause' }).click();
    const paused = await page.getByRole('timer').textContent();
    await page.waitForTimeout(1_200);
    await expect(page.getByRole('timer')).toHaveText(paused!);
    await page.getByRole('button', { name: '+1 min' }).click();
    await expect(page.getByRole('timer')).toContainText(/^1[12]:\d\d/);
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.getByLabel('Your notes').fill('- one claim to check');
    await page.waitForTimeout(1_000); // past the autosave delay: a failed save would replace the hint with an alert
    await expect(page.getByText('Saved automatically.')).toBeVisible();

    // The search button opens the system browser on a fixed URL that main builds (stubbed here, so no browser opens).
    await app.evaluate(({ shell }) => {
      shell.openExternal = async (url: string) => void ((globalThis as { opened?: string }).opened = url);
    });
    await page.getByRole('button', { name: 'Search Wikipedia' }).click();
    const opened = await app.evaluate(() => (globalThis as { opened?: string }).opened);
    expect(opened).toBe(`https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(topic.split(':')[0])}`);

    await page.getByRole('button', { name: 'I’m ready, start speaking' }).click();
    await expect(page.locator('.speaking .topic')).toHaveText(topic);
    await expect(page.getByLabel('Your notes')).toHaveCount(0); // hidden while speaking
    await expect(page.getByRole('timer')).toHaveText(/^1:5/, { timeout: 10_000 }); // a 2:00 speech
    await expect(page.getByRole('list', { name: 'Structure cues' }).locator('[aria-current="step"]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Stop early' }).click();
    await expect(page.getByRole('heading', { level: 1, name: topic })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'History' }).click();
    await expect(page.locator('.history-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.history-table tbody tr')).toContainText('Deep research');
    await expect(page.locator('.history-table tbody tr')).toContainText(topic);

    // Retry from the report: research the same concept again, with a fresh empty notes box.
    await page.locator('.history-table tbody tr').getByRole('button', { name: 'Report' }).click();
    await page.getByRole('region', { name: 'Next focus' }).getByRole('button', { name: 'Retry this topic' }).click();
    await expect(page.getByRole('heading', { level: 1, name: topic })).toBeVisible();
    await expect(page.getByLabel('Your notes')).toHaveValue('');
    await expect(page.getByRole('timer')).toContainText(/^1[01]:\d\d/);
  } finally {
    await app.close();
  }
});

test('leaving research: without notes the session is gone; with notes, after a confirm, History keeps it as not recorded with Delete only', async () => {
  test.setTimeout(60_000);
  const { app, page } = await launch({});
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const research = async () => {
      await page.getByRole('region', { name: 'Deep research' }).getByRole('button', { name: 'Spin a topic' }).click();
      await page.getByRole('button', { name: 'Start research' }).click();
      await expect(page.getByLabel('Your notes')).toBeVisible();
    };
    await research();
    let dialogs = 0;
    page.on('dialog', (d) => void (dialogs++, d.accept()));
    await page.getByRole('button', { name: '‹ Back to home' }).click();
    await expect(page.getByRole('heading', { name: 'Ready to speak?' })).toBeVisible();
    expect(dialogs).toBe(0); // nothing to lose, so no question

    await research();
    await page.getByLabel('Your notes').fill('- worth keeping');
    await page.getByRole('button', { name: '‹ Back to home' }).click();
    await expect(page.getByRole('heading', { name: 'Ready to speak?' })).toBeVisible();
    expect(dialogs).toBe(1);

    await page.getByRole('button', { name: 'History' }).click();
    const rows = page.locator('.history-table tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Not recorded · notes kept');
    await expect(rows.getByRole('button')).toHaveText(['Delete']);
    await expect(rows.locator('audio')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('camera on (fake test-pattern camera): toggle remembered, mirrored preview, calibration retry, frames stamped on the recording clock, video recorded, and a camera section in the report', async () => {
  test.setTimeout(90_000);
  const { app, page, userData } = await launch({});
  try {
    await spinFrom(page, 'Off the cuff');
    await page.getByRole('button', { name: 'Start speaking' }).click();
    const camera = page.getByRole('switch', { name: 'Camera' });
    await expect(camera).toHaveAttribute('aria-checked', 'false'); // first run: off
    await expect(page.locator('video')).toHaveCount(0);
    await camera.click();
    await expect(camera).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).cameraOn).toBe(true);

    // The preview is mirrored on screen only (the tracker reads the unmirrored frames).
    const preview = page.getByLabel('Your camera preview (mirrored)');
    await expect(preview).toBeVisible();
    expect(await preview.evaluate((v) => getComputedStyle(v).transform)).toBe('matrix(-1, 0, 0, 1, 0, 0)');
    await expect(page.getByText('Look at the lens, relaxed face (calibrating)')).toBeVisible({ timeout: 20_000 });
    // A test pattern has no face, so calibration fails and asks for a retry; then they go on without one.
    await expect(page.getByRole('alert')).toContainText('Can’t see you clearly', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('alert')).toContainText('Can’t see you clearly', { timeout: 20_000 });
    await page.getByRole('button', { name: 'Go on without calibrating' }).click();
    await expect(page.getByText(/^REC \d:\d\d$/)).toBeVisible({ timeout: 20_000 });
    await expect(camera).toBeDisabled(); // fixed once recording starts
    await expect(page.getByRole('timer')).toHaveText(/^0:56/, { timeout: 10_000 });
    await page.getByRole('button', { name: 'Stop early' }).click();

    // The report: eye contact (0%: no face in a test pattern), the strip, and why it is uncalibrated.
    await expect(page.locator('.metric', { hasText: 'Eye contact' })).toContainText('Eye contact 0% ● flag', { timeout: 15_000 });
    await expect(page.getByText('Facing the camera', { exact: true })).toBeVisible();
    await expect(page.getByText('Not calibrated: measured against looking straight ahead.')).toBeVisible();

    // On disk: features only, stamped from the recorder's start; a WebM with video and audio; t0Epoch.
    const [id] = readdirSync(path.join(userData, 'sessions'));
    const dir = path.join(userData, 'sessions', id);
    const raw = readFileSync(path.join(dir, 'face-frames.json'), 'utf8');
    const file = JSON.parse(raw) as { delegate: string; baseline: null; frames: { t: number; face: null }[] };
    expect(Object.keys(file).sort()).toEqual(['baseline', 'delegate', 'frames']);
    expect(['GPU', 'CPU']).toContain(file.delegate);
    expect(file.baseline).toBeNull();
    const ts = file.frames.map((f) => f.t);
    expect(ts[0]).toBeLessThan(300); // stamped against t0, not the countdown or the worker's own clock
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
    expect(file.frames.length).toBeGreaterThan(30); // about 4 s at up to 15 fps
    expect(file.frames.every((f) => f.face === null)).toBe(true);
    const webm = readFileSync(path.join(dir, 'recording.webm'));
    expect([webm.includes('A_OPUS'), webm.includes('V_VP8')]).toEqual([true, true]);
    expect(JSON.parse(readFileSync(path.join(dir, 'recording.json'), 'utf8')).t0Epoch).toBeGreaterThan(Date.now() - 120_000);
    console.log(`camera e2e: delegate ${file.delegate}, ${file.frames.length} frames over ${((ts.at(-1)! - ts[0]) / 1000).toFixed(1)} s`);
  } finally {
    await app.close();
  }
});
