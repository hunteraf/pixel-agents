/**
 * Generic hook script for non-Claude CLIs (Codex, Antigravity, ...).
 *
 * Usage (as written into the CLI's hooks file by that provider's installer):
 *   <node> ~/.pixel-agents/hooks/agent-hook.js <providerId>
 *
 * Reads the CLI's hook payload from stdin and POSTs it, untouched, to
 * `/api/hooks/<providerId>` on every live Pixel Agents server. The provider on
 * the server side normalizes it. The script prints NOTHING on stdout: both
 * Codex and Antigravity read a hook's stdout as a decision, and an empty one
 * means "no opinion" -- Pixel Agents only watches, it never allows or denies.
 * Every failure path exits 0 silently.
 */

import { HOOK_API_PREFIX } from '../../../../constants.js';
import { liveServers, postToServer } from '../../claude/hooks/serverRegistry.js';

const HOOK_POST_TIMEOUT_MS = 2000;
const PROVIDER_ID_PATTERN = /^[a-z0-9-]+$/;

async function main(): Promise<void> {
  const providerId = process.argv[2];
  if (!providerId || !PROVIDER_ID_PATTERN.test(providerId)) return;

  let input = '';
  for await (const chunk of process.stdin) input += chunk;

  let data: unknown;
  try {
    data = JSON.parse(input);
  } catch {
    return;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return;
  // The server's hook route requires `session_id` + `hook_event_name`.
  // camelCase CLIs (Antigravity: conversationId, hookEventName) get aliases;
  // the provider still reads its own fields.
  const record = data as Record<string, unknown>;
  if (record.session_id === undefined && typeof record.conversationId === 'string') {
    record.session_id = record.conversationId;
  }
  if (record.hook_event_name === undefined && typeof record.hookEventName === 'string') {
    record.hook_event_name = record.hookEventName;
  }

  const noop = (): void => {};
  const servers = liveServers(noop, `provider=${providerId}`);
  if (servers === null) return;

  const body = JSON.stringify(data);
  await Promise.all(
    servers.map((server) =>
      postToServer(server, {
        path: `${HOOK_API_PREFIX}/${providerId}`,
        body,
        label: `provider=${providerId}`,
        debug: noop,
        timeoutMs: HOOK_POST_TIMEOUT_MS,
      }),
    ),
  );
}

main()
  .catch(() => {})
  .finally(() => process.exit(0));
