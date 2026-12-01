import * as fs from 'fs';
import * as path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { HookEventHandler } from '../src/hookEventHandler.js';
import {
  antigravityHooksFile,
  antigravityProvider,
  areAntigravityHooksInstalled,
  installAntigravityHooks,
  uninstallAntigravityHooks,
} from '../src/providers/hook/antigravity/antigravity.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import {
  areCodexHooksInstalled,
  codexHooksFile,
  codexProvider,
  installCodexHooks,
  uninstallCodexHooks,
} from '../src/providers/hook/codex/codex.js';
import { eventProviderById } from '../src/providers/index.js';
import { SessionRouter } from '../src/sessionRouter.js';

const packageRoot = path.resolve(__dirname, '..', '..');
const haveScript = fs.existsSync(path.join(packageRoot, 'dist', 'hooks', 'agent-hook.js'));

describe('codex provider', () => {
  it('normalizes Claude-shaped Codex payloads without a transcript', () => {
    const start = codexProvider.normalizeHookEvent({
      hook_event_name: 'SessionStart',
      session_id: 's1',
      transcript_path: '/Users/x/.codex/sessions/rollout.jsonl',
      cwd: '/work/app',
      source: 'startup',
    });
    expect(start).toEqual({
      sessionId: 's1',
      event: { kind: 'sessionStart', source: 'startup', cwd: '/work/app' },
    });
    const tool = codexProvider.normalizeHookEvent({
      hook_event_name: 'PreToolUse',
      session_id: 's1',
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
      tool_use_id: 'exec-1',
    });
    expect(tool?.event).toMatchObject({ kind: 'toolStart', toolName: 'Bash', toolId: 'exec-1' });
    expect(codexProvider.formatToolStatus('Bash', { command: 'ls' })).toBe('Running: ls');
    expect(
      codexProvider.normalizeHookEvent({ hook_event_name: 'Stop', session_id: 's1' })?.event,
    ).toEqual({ kind: 'turnEnd' });
  });

  it.skipIf(!haveScript)('installs, detects and removes only its own entries', () => {
    const file = codexHooksFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const theirs = { hooks: [{ type: 'command', command: '/bin/their-hook' }] };
    fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [theirs] } }));

    installCodexHooks(packageRoot);
    installCodexHooks(packageRoot); // idempotent
    expect(areCodexHooksInstalled()).toBe(true);
    const after = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(after.hooks.PreToolUse).toHaveLength(2);
    expect(after.hooks.PreToolUse[0]).toEqual(theirs);
    expect(fs.existsSync(`${file}.pixel-agents.backup`)).toBe(true);

    uninstallCodexHooks();
    expect(areCodexHooksInstalled()).toBe(false);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({
      hooks: { PreToolUse: [theirs] },
    });
  });

  it('refuses to touch an unparseable hooks file', () => {
    const file = codexHooksFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ not json');
    expect(() => installCodexHooks(packageRoot)).toThrow(/not valid JSON/);
    expect(fs.readFileSync(file, 'utf-8')).toBe('{ not json');
  });
});

describe('antigravity provider', () => {
  it('normalizes camelCase Antigravity payloads keyed by conversationId', () => {
    const tool = antigravityProvider.normalizeHookEvent({
      hookEventName: 'PreToolUse',
      conversationId: 'c1',
      cwd: '/work/app',
      toolCall: { id: 'call_1', name: 'run_command', args: { CommandLine: 'npm test' } },
    });
    expect(tool).toEqual({
      sessionId: 'c1',
      event: {
        kind: 'toolStart',
        toolId: 'call_1',
        toolName: 'run_command',
        input: { CommandLine: 'npm test' },
      },
    });
    expect(antigravityProvider.formatToolStatus('run_command', { CommandLine: 'npm test' })).toBe(
      'Running: npm test',
    );
    expect(
      antigravityProvider.normalizeHookEvent({
        hookEventName: 'Stop',
        conversationId: 'c1',
        fullyIdle: false,
      }),
    ).toBeNull();
  });

  it.skipIf(!haveScript)('adds and removes its named hook beside the user’s', () => {
    const file = antigravityHooksFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const theirs = { PreToolUse: [{ matcher: '*', hooks: [{ command: '/bin/guard' }] }] };
    fs.writeFileSync(file, JSON.stringify({ guard: theirs }));

    installAntigravityHooks(packageRoot);
    expect(areAntigravityHooksInstalled()).toBe(true);
    const after = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(after.guard).toEqual(theirs);
    expect(Object.keys(after['pixel-agents'])).toEqual(
      expect.arrayContaining(['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop']),
    );

    uninstallAntigravityHooks();
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ guard: theirs });
  });
});

describe('HookEventHandler routing for other CLIs', () => {
  let agents: AgentStateStore;
  let handler: HookEventHandler;
  let detected: ReturnType<
    typeof vi.fn<
      (sessionId: string, t: string | undefined, cwd: string, providerId: string) => void
    >
  >;

  beforeEach(() => {
    agents = new AgentStateStore();
    handler = new HookEventHandler(
      agents,
      new Map(),
      new Map(),
      claudeProvider,
      new SessionRouter(),
    );
    handler.setProviderResolver(eventProviderById);
    detected = vi.fn((sessionId: string, _t: string | undefined, cwd: string) => {
      const agent = createAgentState({
        id: 7,
        sessionId,
        projectDir: cwd,
        jsonlFile: '',
        isExternal: true,
        hooksOnly: true,
      });
      agents.set(7, agent);
      handler.registerAgent(sessionId, 7);
    });
    handler.setLifecycleCallbacks({ onExternalSessionDetected: detected });
  });

  it('adopts an already-running Antigravity conversation from its first tool event', () => {
    const messages: Array<Record<string, unknown>> = [];
    agents.on('broadcast', (m) => messages.push(m));
    handler.handleEvent('antigravity', {
      hook_event_name: '',
      session_id: '',
      hookEventName: 'PreToolUse',
      conversationId: 'conv-1',
      cwd: '/work/app',
      toolCall: { id: 'call_1', name: 'view_file', args: { AbsolutePath: '/work/app/a.ts' } },
    });
    expect(detected).toHaveBeenCalledWith('conv-1', undefined, '/work/app', 'antigravity');
    expect(messages).toContainEqual(
      expect.objectContaining({ type: 'agentToolStart', id: 7, status: 'Reading a.ts' }),
    );
  });

  it('formats Codex tools with the Codex provider', () => {
    const messages: Array<Record<string, unknown>> = [];
    agents.on('broadcast', (m) => messages.push(m));
    handler.handleEvent('codex', {
      hook_event_name: 'PreToolUse',
      session_id: 'cx-1',
      cwd: '/work/app',
      tool_name: 'apply_patch',
      tool_input: {},
    });
    expect(detected).toHaveBeenCalledWith('cx-1', undefined, '/work/app', 'codex');
    expect(messages).toContainEqual(
      expect.objectContaining({ type: 'agentToolStart', status: 'Editing files' }),
    );
  });

  it("keeps a hooks-only agent's finished tool on screen until the next one starts", () => {
    const messages: Array<Record<string, unknown>> = [];
    agents.on('broadcast', (m) => messages.push(m));
    const ev = (hookEventName: string, extra: Record<string, unknown> = {}) =>
      handler.handleEvent('antigravity', {
        hook_event_name: hookEventName,
        session_id: 'conv-2',
        conversationId: 'conv-2',
        hookEventName,
        cwd: '/work/app',
        ...extra,
      });
    const call = (name: string) => ({ toolCall: { id: name, name, args: {} } });
    ev('PreToolUse', call('list_dir'));
    ev('PostToolUse', call('list_dir'));
    expect(messages.filter((m) => m.type === 'agentToolDone')).toHaveLength(0);
    ev('PreToolUse', call('grep_search'));
    expect(messages.filter((m) => m.type === 'agentToolDone')).toHaveLength(1);
  });
});
