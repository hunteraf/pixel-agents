/**
 * Muse (Meta's desktop assistant, com.meta.endo) -- presence only.
 *
 * Muse has no hooks, no local transcripts and no local API, so nothing says
 * what it is doing. The server's MuseWatcher (museWatcher.ts) watches the app's
 * process instead and feeds this provider synthetic Claude-shaped events:
 * SessionStart when Muse opens, PreToolUse/PostToolUse while its CPU use is
 * high ("Working"), Stop when it calms down, SessionEnd when it quits.
 */

import type { AgentEvent, HookProvider } from '../../../../../core/src/provider.js';

export const MUSE_PROVIDER_ID = 'muse';
export const MUSE_BUSY_TOOL = 'muse_busy';

function normalizeHookEvent(
  raw: Record<string, unknown>,
): { sessionId: string; event: AgentEvent } | null {
  const sessionId = typeof raw.session_id === 'string' ? raw.session_id : undefined;
  if (!sessionId) return null;
  const toolId = typeof raw.tool_use_id === 'string' ? raw.tool_use_id : `${sessionId}-busy`;
  switch (raw.hook_event_name) {
    case 'SessionStart':
      return {
        sessionId,
        event: { kind: 'sessionStart', source: 'startup', cwd: raw.cwd as string | undefined },
      };
    case 'PreToolUse':
      return { sessionId, event: { kind: 'toolStart', toolId, toolName: MUSE_BUSY_TOOL } };
    case 'PostToolUse':
      return { sessionId, event: { kind: 'toolEnd', toolId } };
    case 'Stop':
      return { sessionId, event: { kind: 'turnEnd' } };
    case 'SessionEnd':
      return { sessionId, event: { kind: 'sessionEnd', reason: 'app quit' } };
    default:
      return null;
  }
}

export const museProvider: HookProvider = {
  kind: 'hook',
  id: MUSE_PROVIDER_ID,
  displayName: 'Muse',
  protocolVersion: 1,
  normalizeHookEvent,
  async installHooks() {
    /* nothing to install: the server watches the Muse process */
  },
  async uninstallHooks() {},
  async areHooksInstalled() {
    return true;
  },
  consentDisclosure() {
    return {
      headline: 'Show Muse in the office?',
      disclosure:
        'Pixel Agents watches whether the Muse app is running and how busy its process is. Nothing is read from Muse itself.\n\nTurn off with PIXEL_AGENTS_MUSE=0.',
    };
  },
  formatToolStatus: () => 'Working',
  permissionExemptTools: new Set([MUSE_BUSY_TOOL]),
  subagentToolNames: new Set(),
  readingTools: new Set(),
};
