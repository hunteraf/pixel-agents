/**
 * Guarded read-modify-write of a third-party CLI's JSON hooks file
 * (~/.codex/hooks.json, ~/.gemini/config/hooks.json).
 *
 * Same rules as the Claude settings writer, scaled down:
 *  - an unparseable or non-object file aborts (we never rewrite what we can't read);
 *  - the first write keeps a one-time `<file>.pixel-agents.backup` of the original;
 *  - writes are atomic (tmp + rename) and keep the file's mode (0600 on create).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { bundledScriptPath, copyBundledScript } from '../claude/bundledScripts.js';

export const AGENT_HOOK_SCRIPT = 'agent-hook.js';

/**
 * An absolute node path that survives node upgrades: the first `node` on PATH
 * as found there (a symlink such as /usr/local/bin/node, NOT resolved), since
 * process.execPath is the versioned target (…/Cellar/node/26.7.0/bin/node).
 * Absolute because GUI apps (Antigravity, Codex Desktop) run hooks with a
 * minimal PATH.
 */
function stableNodePath(): string {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.realpathSync(candidate) === fs.realpathSync(process.execPath)) return candidate;
    } catch {
      /* not here */
    }
  }
  return process.execPath;
}

/** The hook command for one provider: absolute node + our installed script + the id. */
export function agentHookCommand(providerId: string): string {
  const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  return `${quote(stableNodePath())} ${quote(bundledScriptPath(AGENT_HOOK_SCRIPT))} ${providerId}`;
}

/** True when `command` is OUR hook command for `providerId` (the script path
 *  followed by the provider id, at the end of the command). */
export function isOurAgentHookCommand(command: unknown, providerId: string): boolean {
  if (typeof command !== 'string') return false;
  const re = new RegExp(`/\\.pixel-agents/hooks/agent-hook\\.js'? ${providerId}\\s*$`, 'i');
  return re.test(command);
}

/** Copy dist/hooks/agent-hook.js to ~/.pixel-agents/hooks/. Throws when it can't. */
export function installAgentHookScript(packageRoot: string): void {
  if (!copyBundledScript(packageRoot, AGENT_HOOK_SCRIPT)) {
    throw new Error(`could not install ${AGENT_HOOK_SCRIPT} from ${packageRoot}/dist/hooks`);
  }
}

export function homePath(...segments: string[]): string {
  return path.join(os.homedir(), ...segments);
}

/** Read the file as a JSON object; `{}` when absent. Throws on anything else. */
export function readJsonObject(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, 'utf-8');
  if (raw.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(
      `${file} is not valid JSON (${e instanceof Error ? e.message : e}); not touching it`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object; not touching it`);
  }
  return parsed as Record<string, unknown>;
}

/** Apply `mutate` to the file's JSON object and write it back atomically.
 *  `mutate` returns false to skip the write (nothing changed). */
export function mutateJsonFile(
  file: string,
  mutate: (obj: Record<string, unknown>) => boolean,
): void {
  const obj = readJsonObject(file);
  if (!mutate(obj)) return;

  const exists = fs.existsSync(file);
  if (exists) {
    const backup = `${file}.pixel-agents.backup`;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const mode = exists ? fs.statSync(file).mode & 0o777 : 0o600;
  const tmp = `${file}.pixel-agents.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode });
  fs.renameSync(tmp, file);
}
