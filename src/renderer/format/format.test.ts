import { describe, expect, it } from 'vitest';
import { historyDate, reportDate } from './format';

const at = (y: number, m: number, d: number, h = 10, min = 42) => new Date(y, m - 1, d, h, min).getTime();

describe('historyDate: relative for today and yesterday (local days), the date before that', () => {
  const now = at(2026, 11, 17, 0, 5);
  it('today gets the 24-hour time', () => {
    expect(historyDate(at(2026, 11, 17, 0, 1), now)).toBe('Today 00:01');
    expect(historyDate(at(2026, 11, 17, 18, 30), at(2026, 11, 17, 23, 0))).toBe('Today 18:30');
  });
  it('a minute before midnight is yesterday, and the day before that is a date', () => {
    expect(historyDate(at(2026, 11, 16, 23, 59), now)).toBe('Yesterday');
    expect(historyDate(at(2026, 11, 15, 23, 59), now)).toBe('15 Nov');
  });
  it('yesterday across a month and a year end', () => {
    expect(historyDate(at(2026, 12, 31, 22), at(2027, 1, 1, 9))).toBe('Yesterday');
    expect(historyDate(at(2026, 10, 31), at(2026, 11, 1))).toBe('Yesterday');
  });
  it('another year says which', () => {
    expect(historyDate(at(2025, 11, 15), now)).toBe('15 Nov 2025');
  });
});

describe('reportDate', () => {
  it('day, month and the 24-hour time', () => {
    expect(reportDate(at(2026, 11, 17, 14, 2))).toBe('17 Nov, 14:02');
  });
});
