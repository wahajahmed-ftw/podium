import { describe, expect, it } from 'vitest';
import { addMinute, pause, remainingMs, researchClock, resume, startTimer } from './research';

const MIN = 60_000;

/** A fake clock: the timer only ever sees the `now` it is given. */
describe('research timer', () => {
  it('counts down from an absolute deadline, so late or skipped ticks never drift it', () => {
    const t = startTimer(10 * MIN, 1_000);
    expect(remainingMs(t, 1_000)).toBe(10 * MIN);
    expect(remainingMs(t, 1_000 + 3 * MIN + 17)).toBe(7 * MIN - 17); // one tick 3 min late reads the same as many on time
    expect(researchClock(t, 1_000 + 48_000).label).toBe('09:12');
  });

  it('pause stores the time left; nothing passes while paused; resume picks up from there', () => {
    const paused = pause(startTimer(10 * MIN, 0), 2 * MIN);
    expect(remainingMs(paused, 2 * MIN)).toBe(8 * MIN);
    expect(remainingMs(paused, 50 * MIN)).toBe(8 * MIN);
    const running = resume(paused, 50 * MIN);
    expect(remainingMs(running, 51 * MIN)).toBe(7 * MIN);
  });

  it('+1 min adds to the time left, running or paused', () => {
    expect(remainingMs(addMinute(startTimer(MIN, 0), 30_000), 30_000)).toBe(90_000);
    expect(remainingMs(addMinute(pause(startTimer(MIN, 0), 30_000), 40_000), 99 * MIN)).toBe(90_000);
  });

  it('after time is up, +1 min gives a full minute from now, not from the old deadline', () => {
    const t = addMinute(startTimer(MIN, 0), 5 * MIN);
    expect(remainingMs(t, 5 * MIN)).toBe(MIN);
  });

  it("at zero it shows Time's up and stays there; it never asks to start the speech", () => {
    const t = startTimer(MIN, 0);
    expect(researchClock(t, MIN - 1)).toEqual({ label: '00:01', timesUp: false });
    expect(researchClock(t, MIN)).toEqual({ label: "Time's up", timesUp: true });
    expect(researchClock(t, 30 * MIN)).toEqual({ label: "Time's up", timesUp: true });
  });
});
