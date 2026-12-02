import { describe, expect, it } from 'vitest';

import { MuseTracker, parseCpuTime } from '../src/museWatcher.js';
import { museProvider } from '../src/providers/hook/muse/muse.js';

const names = (evs: Record<string, unknown>[]) => evs.map((e) => e.hook_event_name);

describe('MuseTracker', () => {
  it('parses ps cpu times', () => {
    expect(parseCpuTime('5:28.84')).toBeCloseTo(328.84);
    expect(parseCpuTime('1:00:01.5')).toBeCloseTo(3601.5);
    expect(parseCpuTime('x')).toBeUndefined();
  });

  it('starts, works while CPU is high, stops when quiet, ends on quit', () => {
    const t = new MuseTracker();
    expect(names(t.sample({ pid: 5, cpuSeconds: 10 }, 0))).toEqual(['SessionStart']);
    expect(names(t.sample({ pid: 5, cpuSeconds: 10.1 }, 3000))).toEqual([]); // idle ~3%
    expect(names(t.sample({ pid: 5, cpuSeconds: 11.5 }, 6000))).toEqual(['PreToolUse']);
    expect(names(t.sample({ pid: 5, cpuSeconds: 13 }, 9000))).toEqual([]);
    expect(names(t.sample({ pid: 5, cpuSeconds: 13.05 }, 12000))).toEqual([]);
    expect(names(t.sample({ pid: 5, cpuSeconds: 13.1 }, 15000))).toEqual(['PostToolUse', 'Stop']);
    expect(names(t.sample({ pid: 5, cpuSeconds: 15 }, 18000))).toEqual(['PreToolUse']);
    expect(names(t.sample(undefined, 21000))).toEqual(['PostToolUse', 'SessionEnd']);
  });

  it('treats a new pid as a new session', () => {
    const t = new MuseTracker();
    t.sample({ pid: 5, cpuSeconds: 1 }, 0);
    const evs = t.sample({ pid: 6, cpuSeconds: 1 }, 3000);
    expect(names(evs)).toEqual(['SessionEnd', 'SessionStart']);
    expect(evs.map((e) => e.session_id)).toEqual(['muse-5', 'muse-6']);
  });

  it('normalizes the synthetic events', () => {
    const t = new MuseTracker();
    const [start] = t.sample({ pid: 9, cpuSeconds: 0 }, 0);
    expect(museProvider.normalizeHookEvent(start)?.event.kind).toBe('sessionStart');
    const [busy] = t.sample({ pid: 9, cpuSeconds: 3 }, 3000);
    expect(museProvider.normalizeHookEvent(busy)?.event).toMatchObject({ kind: 'toolStart' });
    expect(museProvider.formatToolStatus('muse_busy')).toBe('Working');
  });
});
