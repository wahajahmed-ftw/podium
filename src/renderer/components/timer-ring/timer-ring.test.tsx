import { describe, expect, it } from 'vitest';
import { formatClock, ringState } from './timer-ring';

const MIN = 60_000;

describe('ringState', () => {
  it('turns amber at 75% and red at 95% of the speech', () => {
    expect(ringState(44_999, MIN).tone).toBe('calm');
    expect(ringState(45_000, MIN).tone).toBe('amber');
    expect(ringState(56_999, MIN).tone).toBe('amber');
    expect(ringState(57_000, MIN).tone).toBe('red');
  });
  it('counts down whole seconds, never showing 0:00 while time is left', () => {
    expect(ringState(0, MIN).label).toBe('1:00');
    expect(ringState(999, MIN).label).toBe('1:00');
    expect(ringState(1_000, MIN).label).toBe('0:59');
    expect(ringState(59_001, MIN).label).toBe('0:01');
  });
  it('gives 5 s of wrap-up at zero, then stops', () => {
    expect(ringState(60_000, MIN)).toMatchObject({ tone: 'wrap-up', label: 'Wrap up', stop: false });
    expect(ringState(64_999, MIN).stop).toBe(false);
    expect(ringState(65_000, MIN).stop).toBe(true);
    expect(ringState(59_999, MIN).stop).toBe(false);
  });
});

describe('formatClock', () => {
  it('pads seconds and rolls minutes', () => {
    expect([0, 5, 59, 60, 65, 600].map(formatClock)).toEqual(['0:00', '0:05', '0:59', '1:00', '1:05', '10:00']);
  });
});
