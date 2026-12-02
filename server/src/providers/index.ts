/**
 * Provider registry: re-exports all bundled providers.
 *
 * Adding a new CLI provider:
 *   1. Create `server/src/providers/hook/<cli>/<cli>.ts` implementing HookProvider.
 *      (File-based and stream-based provider types will land when the first such
 *       provider ships.)
 *   2. Add an export line below.
 *
 * The adapter (VS Code extension, standalone CLI, etc.) imports from here rather
 * than reaching into each provider directory directly.
 */

import type { HookProvider } from '../../../core/src/provider.js';
import { antigravityProvider } from './hook/antigravity/antigravity.js';
import { claudeProvider } from './hook/claude/claude.js';
import { codexProvider } from './hook/codex/codex.js';
import { museProvider } from './hook/muse/muse.js';

export { claudeProvider };
export { copyHookScript } from './hook/claude/claudeHookInstaller.js';

/** Every bundled hook provider, in registration order. The consent gate loops
 *  over this at the webviewReady handshake (one ask per provider that needs
 *  one) and `hooksConsentResponse` resolves its provider id against it. */
export const hookProviders: readonly HookProvider[] = [claudeProvider];

/** Hooks-only providers for other CLIs. They are NOT in `hookProviders` (the
 *  in-app consent gate only knows Claude); their hooks are installed
 *  explicitly with `pixel-agents hooks install <id>`. Their events are routed
 *  by id through `eventProviderById`. */
export { antigravityProvider, codexProvider, museProvider };
export const externalHookProviders: readonly HookProvider[] = [
  codexProvider,
  antigravityProvider,
  museProvider,
];

/** Provider that normalizes events POSTed to /api/hooks/:providerId. */
export function eventProviderById(id: string): HookProvider | undefined {
  return [...hookProviders, ...externalHookProviders].find((p) => p.id === id);
}

/** Resolve a wire-supplied provider id, or undefined for an unknown one —
 *  the caller writes nothing on undefined (fail-closed, like a junk choice). */
export function hookProviderById(id: unknown): HookProvider | undefined {
  return typeof id === 'string' ? hookProviders.find((p) => p.id === id) : undefined;
}
