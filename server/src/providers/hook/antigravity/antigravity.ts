/**
 * Google Antigravity provider (agy CLI + Antigravity app), hooks-only.
 *
 * Antigravity runs lifecycle hooks from `hooks.json` in a customization root;
 * the global one is ~/.gemini/config/hooks.json. Its format is NOT Claude's:
 * top-level keys are hook NAMES, each mapping events to handlers, and payloads
 * are camelCase (`conversationId`, `hookEventName`, `toolCall.{id,name,args}`).
 * We install one named hook, "pixel-agents".
 *
 * Events: SessionStart, PreInvocation, PreToolUse, PostToolUse, Stop. There is
 * no SessionEnd, so an Antigravity character stays until closed in the office.
 * The hook prints nothing: an empty PreToolUse answer leaves the decision to
 * Antigravity and any other hook.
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

const PROVIDER_ID = 'antigravity';
/** Our named hook in hooks.json. */
const HOOK_NAME = 'pixel-agents';
const HOOK_TIMEOUT_S = 5;

export function antigravityHooksFile(): string {
  return homePath('.gemini', 'config', 'hooks.json');
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function clip(s: string): string {
  return s.length > BASH_COMMAND_DISPLAY_MAX_LENGTH
    ? s.slice(0, BASH_COMMAND_DISPLAY_MAX_LENGTH) + '…'
    : s;
}

function cwdOf(raw: Record<string, unknown>): string | undefined {
  const cwd = str(raw.cwd);
  if (cwd) return cwd;
  const ws = raw.workspacePaths;
  return Array.isArray(ws) && typeof ws[0] === 'string' ? ws[0] : undefined;
}

// ── normalize ──

function normalizeHookEvent(
  raw: Record<string, unknown>,
): { sessionId: string; event: AgentEvent } | null {
  const eventName = str(raw.hookEventName) ?? str(raw.hook_event_name);
  const sessionId = str(raw.conversationId) ?? str(raw.session_id);
  if (!eventName || !sessionId) return null;

  switch (eventName) {
    case 'SessionStart':
      return { sessionId, event: { kind: 'sessionStart', source: 'startup', cwd: cwdOf(raw) } };
    case 'PreInvocation':
      // The model is about to run: confirms a pending session (no visual change).
      return { sessionId, event: { kind: 'progress', toolId: '', data: null } };
    case 'PreToolUse': {
      const call = (raw.toolCall ?? {}) as Record<string, unknown>;
      return {
        sessionId,
        event: {
          kind: 'toolStart',
          toolId: str(call.id) ?? `hook-${Date.now()}`,
          toolName: str(call.name) ?? 'tool',
          input: typeof call.args === 'object' && call.args !== null ? call.args : {},
        },
      };
    }
    case 'PostToolUse':
      return { sessionId, event: { kind: 'toolEnd', toolId: 'current' } };
    case 'Stop':
      // A Stop hook that keeps the agent going (continuationActive) isn't the
      // end of the turn; fullyIdle=false means background work is still running.
      if (raw.fullyIdle === false) return null;
      return { sessionId, event: { kind: 'turnEnd' } };
    default:
      return null;
  }
}

// ── status text ──

export function formatToolStatus(toolName: string, input?: unknown): string {
  const inp = (input ?? {}) as Record<string, unknown>;
  const file = str(inp.AbsolutePath) ?? str(inp.TargetFile) ?? str(inp.FilePath) ?? str(inp.path);
  const base = file ? path.basename(file) : '';
  switch (toolName) {
    case 'run_command': {
      const cmd = str(inp.CommandLine) ?? '';
      return cmd ? `Running: ${clip(cmd)}` : 'Running command';
    }
    case 'view_file':
    case 'view_file_outline':
    case 'view_code_item':
      return base ? `Reading ${base}` : 'Reading files';
    case 'write_to_file':
      return base ? `Writing ${base}` : 'Writing file';
    case 'replace_file_content':
    case 'multi_replace_file_content':
      return base ? `Editing ${base}` : 'Editing file';
    case 'list_dir':
    case 'find_by_name':
      return 'Searching files';
    case 'grep_search':
    case 'codebase_search':
      return 'Searching code';
    case 'read_url_content':
      return 'Fetching web content';
    case 'search_web':
      return 'Searching the web';
    default:
      if (toolName.startsWith('browser_')) return 'Using the browser';
      return `Using ${toolName}`;
  }
}

// ── install / uninstall ──

function ourHookSpec(command: string): Record<string, unknown> {
  const handler = { type: 'command', command, timeout: HOOK_TIMEOUT_S };
  return {
    SessionStart: [handler],
    PreInvocation: [handler],
    PreToolUse: [{ matcher: '*', hooks: [handler] }],
    PostToolUse: [{ matcher: '*', hooks: [handler] }],
    Stop: [handler],
  };
}

/** Our named hook is ours only if every command in it is our script. */
function isOurSpec(spec: unknown): boolean {
  if (typeof spec !== 'object' || spec === null) return false;
  const commands: unknown[] = [];
  for (const handlers of Object.values(spec)) {
    if (!Array.isArray(handlers)) continue;
    for (const h of handlers) {
      if (typeof h !== 'object' || h === null) continue;
      const inner = (h as { hooks?: unknown }).hooks;
      if (Array.isArray(inner)) {
        for (const ih of inner) commands.push((ih as { command?: unknown })?.command);
      } else {
        commands.push((h as { command?: unknown }).command);
      }
    }
  }
  return commands.length > 0 && commands.every((c) => isOurAgentHookCommand(c, PROVIDER_ID));
}

export function installAntigravityHooks(packageRoot: string): void {
  installAgentHookScript(packageRoot);
  const command = agentHookCommand(PROVIDER_ID);
  mutateJsonFile(antigravityHooksFile(), (obj) => {
    const existing = obj[HOOK_NAME];
    if (existing !== undefined && !isOurSpec(existing)) {
      throw new Error(
        `${antigravityHooksFile()} already has a "${HOOK_NAME}" hook that isn't ours; not touching it`,
      );
    }
    obj[HOOK_NAME] = ourHookSpec(command);
    return true;
  });
}

export function uninstallAntigravityHooks(): void {
  mutateJsonFile(antigravityHooksFile(), (obj) => {
    if (!isOurSpec(obj[HOOK_NAME])) return false;
    delete obj[HOOK_NAME];
    return true;
  });
}

export function areAntigravityHooksInstalled(): boolean {
  try {
    return isOurSpec(readJsonObject(antigravityHooksFile())[HOOK_NAME]);
  } catch {
    return false;
  }
}

// ── provider ──

export const antigravityProvider: HookProvider = {
  kind: 'hook',
  id: PROVIDER_ID,
  displayName: 'Antigravity',
  protocolVersion: 1,
  normalizeHookEvent,
  async installHooks() {
    throw new Error('Install Antigravity hooks with: pixel-agents hooks install antigravity');
  },
  async uninstallHooks() {
    uninstallAntigravityHooks();
  },
  async areHooksInstalled() {
    return areAntigravityHooksInstalled();
  },
  consentDisclosure() {
    return {
      headline: 'Show Antigravity agents in the office?',
      disclosure:
        'Adds a "pixel-agents" hook to ~/.gemini/config/hooks.json. Antigravity then sends each hook event (conversation id, working directory, tool name and arguments, your last prompt) to this local server only.\n\nUndo with: pixel-agents hooks uninstall antigravity',
    };
  },
  formatToolStatus,
  permissionExemptTools: new Set(),
  subagentToolNames: new Set(),
  readingTools: new Set([
    'view_file',
    'view_file_outline',
    'view_code_item',
    'list_dir',
    'find_by_name',
    'grep_search',
    'codebase_search',
    'read_url_content',
    'search_web',
  ]),
};
