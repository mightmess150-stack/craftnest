/**
 * Read and write `server.properties` without losing anything.
 *
 * The file belongs to the customer, not to us: it carries comments, ordering,
 * and dozens of keys this panel has no opinion about. Parsing to an object and
 * serialising it back would silently discard all of that, so the document is
 * kept as a line list and edits are applied in place.
 */

/**
 * Java's Properties format escapes a few characters on write. Minecraft only
 * ever produces these, and unescaping the rest would corrupt Windows paths.
 * One pass, left to right, so `\\n` (an escaped backslash, then `n`) stays a
 * backslash and an `n` rather than becoming a line break.
 */
const JAVA_ESCAPE = /\\(?:u([0-9a-fA-F]{4})|([ntr])|([:=#!\\]))/g;
const JAVA_CONTROL = { n: '\n', t: '\t', r: '\r' };

function unescapeValue(raw) {
  return raw.replace(JAVA_ESCAPE, (_, hex, control, literal) => (
    hex ? String.fromCharCode(parseInt(hex, 16)) : control ? JAVA_CONTROL[control] : literal
  ));
}

/**
 * With `unicode`, anything outside printable ASCII goes out as `\uXXXX`, the
 * way `Properties.store` writes it: `§` becomes `\u00A7`, which every Java
 * server version reads, where a raw UTF-8 `§` is `Â§` to the older ones.
 * Bedrock's file is not a Java Properties file: BDS reads every byte after the
 * first `=` as it stands, so a Bedrock value goes out untouched (see
 * `rawValueProblem` for what it cannot hold).
 */
function escapeValue(value, { unicode = false } = {}) {
  if (!unicode) return String(value);
  const text = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  return text.replace(
    /[^\x20-\x7e]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
  );
}

/**
 * `\uXXXX` escapes (four hex digits, either case) turned into the characters
 * they name, so the `\u00A7` a customer types, or copies from the Java file, is
 * the `§` the game draws. A surrogate pair such as `\uD83D\uDE00` joins into
 * one emoji.
 *
 * @param {string} text
 * @returns {string}
 */
export function decodeEscapes(text) {
  return String(text ?? '').replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/** What the game lets a MOTD hold, counted in characters after decoding. */
export const MOTD_MAX_LENGTH = 256;

/**
 * How many characters a MOTD has once escapes are decoded and a surrogate pair
 * counts once, which is how the game counts them. `\u00A7` is one character.
 *
 * @param {string} text
 * @returns {number}
 */
export function motdLength(text) {
  return Array.from(decodeEscapes(text)).length;
}

/**
 * The MOTD decoded and cut to `max` characters. Escapes are decoded before the
 * cut, so the limit never falls inside `\u00A7`, and the cut walks code points,
 * so it never splits an emoji in half.
 *
 * @param {string} text
 * @param {number} [max]
 * @returns {string}
 */
export function clampMotd(text, max = MOTD_MAX_LENGTH) {
  const chars = Array.from(decodeEscapes(text));
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('');
}

/**
 * Why a value cannot go into a Bedrock `server.properties` as it stands, or
 * null. A line break ends the line, so whatever follows becomes a new line.
 * BDS stops `server-name` at a second `=`: `server-name=A=B` is announced as
 * `A`. The two answers are the i18n keys under `dashboard.serverNameProblem`.
 *
 * @param {string} key
 * @param {string} value
 * @returns {'lineBreak'|'equals'|null}
 */
export function rawValueProblem(key, value) {
  const text = String(value ?? '');
  if (/[\r\n]/.test(text)) return 'lineBreak';
  if (key === 'server-name' && text.includes('=')) return 'equals';
  return null;
}

/**
 * @param {string} text
 * @param {{ escapes?: boolean }} [options] `escapes` (the default) reads a Java
 *   file's `\uXXXX`, `\n` and friends; off for Bedrock, whose values are literal.
 * @returns {{ lines: Array<{raw: string, key?: string, value?: string}>, values: Record<string,string> }}
 */
export function parseProperties(text, { escapes = true } = {}) {
  const lines = String(text ?? '').split(/\r?\n/).map((raw) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      return { raw };
    }
    const separator = raw.search(/[=:]/);
    if (separator === -1) return { raw };
    const key = raw.slice(0, separator).trim();
    if (!key) return { raw };
    const value = raw.slice(separator + 1).trim();
    return { raw, key, value: escapes ? unescapeValue(value) : value };
  });

  const values = {};
  lines.forEach((line) => {
    if (line.key != null) values[line.key] = line.value;
  });

  return { lines, values };
}

/** A value the Bedrock file cannot hold. `problem` is `rawValueProblem`'s word. */
export class PropertiesValueError extends Error {
  constructor(key, problem) {
    super(`${key}: ${problem}`);
    this.name = 'PropertiesValueError';
    this.key = key;
    this.problem = problem;
  }
}

/**
 * Apply changes to a parsed document and render it back to text.
 *
 * Only keys present in `changes` are touched. Keys the file does not already
 * have are appended; everything else keeps its original bytes.
 *
 * @param {{ lines: Array<{raw: string, key?: string}> }} doc
 * @param {Record<string, string|number|boolean>} changes
 * @param {{ unicodeEscapes?: boolean }} [options] `unicodeEscapes` for a Java
 *   server's file: non-ASCII is spelled `\uXXXX` and `\`, newline, CR and tab
 *   are escaped. Off for Bedrock, whose values are written as they are.
 * @returns {string}
 * @throws {PropertiesValueError} when a Bedrock value cannot be written raw.
 */
export function serializeProperties(doc, changes = {}, { unicodeEscapes = false } = {}) {
  const pending = new Map(Object.entries(changes));
  if (!unicodeEscapes) {
    pending.forEach((value, key) => {
      const problem = rawValueProblem(key, value);
      if (problem) throw new PropertiesValueError(key, problem);
    });
  }
  const escape = (value) => escapeValue(value, { unicode: unicodeEscapes });
  const out = (doc?.lines || []).map((line) => {
    if (line.key == null || !pending.has(line.key)) return line.raw;
    const value = pending.get(line.key);
    pending.delete(line.key);
    return `${line.key}=${escape(value)}`;
  });

  pending.forEach((value, key) => {
    out.push(`${key}=${escape(value)}`);
  });

  return out.join('\n');
}

/** Properties whose value is a yes/no toggle rather than free text. */
export function asBool(value) {
  return String(value).toLowerCase() === 'true';
}

/**
 * The console command that applies a join-list toggle to a running server.
 *
 * The rest of `server.properties` is read once at boot, but the join list has
 * a live switch: Java's `whitelist on|off`, Bedrock's `allowlist on|off`. Null
 * for any other key, which waits for the restart as it always has.
 *
 * @param {string} key
 * @param {string|boolean} value
 * @returns {string|null}
 */
export function joinListCommand(key, value) {
  const verb = key === 'white-list' ? 'whitelist' : key === 'allow-list' ? 'allowlist' : null;
  if (!verb) return null;
  return `${verb} ${asBool(value) ? 'on' : 'off'}`;
}
