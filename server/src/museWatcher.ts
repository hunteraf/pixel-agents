/**
 * Watches the Muse app's process (macOS) and turns what it sees into synthetic
 * hook events for the `muse` provider. See providers/hook/muse/muse.ts.
 *
 * Busy = the main process used more than BUSY_CPU_FRACTION of a core between
 * two polls; it stays "Working" until IDLE_POLLS quiet polls in a row.
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';

import { MUSE_PROVIDER_ID } from './providers/hook/muse/muse.js';

const MUSE_EXECUTABLE = '/Applications/Muse.app/Contents/MacOS/Muse';
const POLL_MS = 3000;
const BUSY_CPU_FRACTION = 0.2;
const IDLE_POLLS = 2;

type Emit = (providerId: string, event: Record<string, unknown>) => void;

/** "1:02:03.45" / "5:28.84" / "12.5" -> seconds. */
export function parseCpuTime(s: string): number | undefined {
  const parts = s.trim().split(':').map(Number);
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

/** Pure state machine, fed one sample per poll; returns the events to emit. */
export class MuseTracker {
  private pid: number | undefined;
  private lastCpu = 0;
  private lastAt = 0;
  private busy = false;
  private quiet = 0;
  private busyCount = 0;

  private ev(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { session_id: `muse-${this.pid}`, hook_event_name: name, cwd: os.homedir(), ...extra };
  }

  sample(
    proc: { pid: number; cpuSeconds: number } | undefined,
    now: number,
  ): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    if (this.pid !== undefined && proc?.pid !== this.pid) {
      if (this.busy) out.push(this.ev('PostToolUse', { tool_use_id: this.toolId() }));
      out.push(this.ev('SessionEnd'));
      this.pid = undefined;
      this.busy = false;
    }
    if (!proc) return out;
    if (this.pid === undefined) {
      this.pid = proc.pid;
      this.lastCpu = proc.cpuSeconds;
      this.lastAt = now;
      this.quiet = 0;
      out.push(this.ev('SessionStart'));
      return out;
    }
    const wall = (now - this.lastAt) / 1000;
    const frac = wall > 0 ? (proc.cpuSeconds - this.lastCpu) / wall : 0;
    this.lastCpu = proc.cpuSeconds;
    this.lastAt = now;
    if (frac >= BUSY_CPU_FRACTION) {
      this.quiet = 0;
      if (!this.busy) {
        this.busy = true;
        this.busyCount++;
        out.push(this.ev('PreToolUse', { tool_use_id: this.toolId() }));
      }
    } else if (this.busy && ++this.quiet >= IDLE_POLLS) {
      this.busy = false;
      out.push(this.ev('PostToolUse', { tool_use_id: this.toolId() }));
      out.push(this.ev('Stop'));
    }
    return out;
  }

  private toolId(): string {
    return `muse-${this.pid}-busy-${this.busyCount}`;
  }
}

function readMuseProcess(): Promise<{ pid: number; cpuSeconds: number } | undefined> {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-Ao', 'pid=,time=,comm='], { timeout: 2000 }, (err, stdout) => {
      if (err) return resolve(undefined);
      for (const line of stdout.split('\n')) {
        const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
        if (!m || m[3] !== MUSE_EXECUTABLE) continue;
        const cpuSeconds = parseCpuTime(m[2]);
        if (cpuSeconds !== undefined) return resolve({ pid: Number(m[1]), cpuSeconds });
      }
      resolve(undefined);
    });
  });
}

/** Start watching when on macOS with Muse installed (opt out: PIXEL_AGENTS_MUSE=0).
 *  Returns a stop function, or undefined when not started. */
export function startMuseWatcher(emit: Emit): (() => void) | undefined {
  if (process.platform !== 'darwin' || process.env.PIXEL_AGENTS_MUSE === '0') return undefined;
  if (!fs.existsSync(MUSE_EXECUTABLE)) return undefined;
  const tracker = new MuseTracker();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const proc = await readMuseProcess();
      for (const event of tracker.sample(proc, Date.now())) emit(MUSE_PROVIDER_ID, event);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), POLL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
