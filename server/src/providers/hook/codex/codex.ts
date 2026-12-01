/**
 * Codex CLI / Codex Desktop provider (hooks-only).
 *
 * Codex (>= 0.12x, `hooks` feature stable) runs command hooks from
 * ~/.codex/hooks.json with Claude-shaped payloads (snake_case `session_id`,
 * `hook_event_name`, `tool_name`, `tool_input`, `cwd`). Codex asks the user to
 * review new hooks once before they run.
 *
 * Codex transcripts (~/.codex/sessions/.../rollout-*.jsonl) are NOT Claude
 * JSONL, so the provider never hands a transcript path to the runtime: Codex
 * agents are hooks-only (all state from hooks).
 */

import * as path from 'path';

import type { AgentEvent, HookProvider } from '../../../../../core/src/provider.js';
import { BASH_COMMAND_DISPLAY_MAX_LENGTH } from '../../../constants.js';
import {
  agentHookCommand,
  homePath,
  installAgentHookScript,
  isOurAgentHookCommand,
  mutateJsonFile,
  readJsonObject,
} from '../shared/jsonHooksFile.js';

const PROVIDER_ID = 'codex';
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest']);
const CODEX_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'Stop',
  'SessionEnd',
] as const;
const HOOK_TIMEOUT_S = 5;

export function codexHooksFile(): string {
  return homePath('.codex', 'hooks.json');
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function clip(s: string): string {
  return s.length > BASH_COMMAND_DISPLAY_MAX_LENGTH
    ? s.slice(0, BASH_COMMAND_DISPLAY_MAX_LENGTH) + '…'
    : s;
}

// ── normalize ──

function normalizeHookEvent(
  raw: Record<string, unknown>,
): { sessionId: string; event: AgentEvent } | null {
  const eventName = str(raw.hook_event_name);
  const sessionId = str(raw.session_id);
  if (!eventName || !sessionId) return null;

  switch (eventName) {
    case 'SessionStart':
      return {
        sessionId,
        event: { kind: 'sessionStart', source: str(raw.source), cwd: str(raw.cwd) },
      };
    case 'UserPromptSubmit':
      // No AgentEvent for "turn started"; `progress` is dropped by the handler
      // but still confirms a pending session (the character appears).
      return { sessionId, event: { kind: 'progress', toolId: '', data: null } };
    case 'PreToolUse': {
      const input =
        typeof raw.tool_input === 'object' && raw.tool_input !== null ? raw.tool_input : {};
      return {
        sessionId,
        event: {
          kind: 'toolStart',
          toolId: str(raw.tool_use_id) ?? `hook-${Date.now()}`,
          toolName: str(raw.tool_name) ?? 'tool',
          input,
        },
      };
    }
    case 'PostToolUse':
      return { sessionId, event: { kind: 'toolEnd', toolId: 'current' } };
    case 'PermissionRequest':
      return { sessionId, event: { kind: 'permissionRequest' } };
    case 'Stop':
      return { sessionId, event: { kind: 'turnEnd' } };
    case 'SessionEnd':
      return { sessionId, event: { kind: 'sessionEnd', reason: str(raw.reason) } };
    default:
      return null;
  }
}

// ── status text ──

export function formatToolStatus(toolName: string, input?: unknown): string {
  const inp = (input ?? {}) as Record<string, unknown>;
  switch (toolName) {
    case 'Bash':
    case 'shell':
    case 'exec_command':
    case 'local_shell': {
      const cmd = Array.isArray(inp.command)
        ? inp.command.join(' ')
        : (str(inp.command) ?? str(inp.cmd) ?? '');
      return cmd ? `Running: ${clip(cmd)}` : 'Running command';
    }
    case 'apply_patch':
    case 'Edit':
    case 'Write': {
      const file = str(inp.file_path) ?? str(inp.path);
      return file ? `Editing ${path.basename(file)}` : 'Editing files';
    }
    case 'Read':
    case 'view_image':
      return 'Reading files';
    case 'web_search':
    case 'WebSearch':
      return 'Searching the web';
    case 'update_plan':
      return 'Planning';
    case 'spawn_agent':
    case 'spawnAgent':
      return 'Running subtask';
    default:
      if (toolName.startsWith('mcp__')) {
        const parts = toolName.split('__');
        return `Using ${parts[parts.length - 1]}`;
      }
      return `Using ${toolName}`;
  }
}

// ── install / uninstall ──

interface HookGroup {
  matcher?: string;
  hooks: Array<Record<string, unknown>>;
}

function isOurGroup(group: unknown): boolean {
  if (typeof group !== 'object' || group === null) return false;
  const hooks = (group as { hooks?: unknown }).hooks;
  return (
    Array.isArray(hooks) &&
    hooks.length > 0 &&
    hooks.every(
      (h) =>
        typeof h === 'object' &&
        h !== null &&
        isOurAgentHookCommand((h as { command?: unknown }).command, PROVIDER_ID),
    )
  );
}

function hooksObject(
  obj: Record<string, unknown>,
  create: boolean,
): Record<string, unknown> | null {
  const hooks = obj.hooks;
  if (hooks === undefined) {
    if (!create) return null;
    const fresh: Record<string, unknown> = {};
    obj.hooks = fresh;
    return fresh;
  }
  if (typeof hooks !== 'object' || hooks === null || Array.isArray(hooks)) {
    throw new Error(`${codexHooksFile()}: "hooks" is not an object; not touching it`);
  }
  return hooks as Record<string, unknown>;
}

export function installCodexHooks(packageRoot: string): void {
  installAgentHookScript(packageRoot);
  const command = agentHookCommand(PROVIDER_ID);
  mutateJsonFile(codexHooksFile(), (obj) => {
    const hooks = hooksObject(obj, true)!;
    for (const event of CODEX_HOOK_EVENTS) {
      const existing = hooks[event];
      if (existing !== undefined && !Array.isArray(existing)) {
        throw new Error(`${codexHooksFile()}: hooks.${event} is not an array; not touching it`);
      }
      const kept = ((existing as unknown[] | undefined) ?? []).filter((g) => !isOurGroup(g));
      const group: HookGroup = {
        hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }],
      };
      if (TOOL_EVENTS.has(event)) group.matcher = '.*';
      hooks[event] = [...kept, group];
    }
    return true;
  });
}

export function uninstallCodexHooks(): void {
  mutateJsonFile(codexHooksFile(), (obj) => {
    const hooks = hooksObject(obj, false);
    if (!hooks) return false;
    let changed = false;
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) continue;
      const kept = groups.filter((g) => !isOurGroup(g));
      if (kept.length === groups.length) continue;
      changed = true;
      if (kept.length === 0) delete hooks[event];
      else hooks[event] = kept;
    }
    return changed;
  });
}

export function areCodexHooksInstalled(): boolean {
  try {
    const hooks = readJsonObject(codexHooksFile()).hooks;
    if (typeof hooks !== 'object' || hooks === null) return false;
    return Object.values(hooks).some((groups) => Array.isArray(groups) && groups.some(isOurGroup));
  } catch {
    return false;
  }
}

// ── provider ──

export const codexProvider: HookProvider = {
  kind: 'hook',
  id: PROVIDER_ID,
  displayName: 'Codex',
  protocolVersion: 1,
  normalizeHookEvent,
  async installHooks() {
    throw new Error('Install Codex hooks with: pixel-agents hooks install codex');
  },
  async uninstallHooks() {
    uninstallCodexHooks();
  },
  async areHooksInstalled() {
    return areCodexHooksInstalled();
  },
  consentDisclosure() {
    return {
      headline: 'Show Codex agents in the office?',
      disclosure:
        'Adds Pixel Agents entries to ~/.codex/hooks.json. Codex then sends each hook event (session id, working directory, tool name and input) to this local server only.\n\nUndo with: pixel-agents hooks uninstall codex',
    };
  },
  formatToolStatus,
  permissionExemptTools: new Set(['update_plan']),
  subagentToolNames: new Set(),
  readingTools: new Set(['Read', 'view_image', 'web_search', 'WebSearch']),
};
