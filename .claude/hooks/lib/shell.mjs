// A small shell-command parser for the guard hooks (BUILD 7.2, "parsing policy, sized to
// accidents"). It splits a Bash tool command into simple commands and records, per word, whether
// the guard can know its value. It doesn't try to be a shell: constructs it can't follow
// (backticks, nested $(…)) set `opaque`, and the guards then fall back to a text scan.

import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

const OPERATORS = ['&&', '||', ';;', '|&', ';', '|', '&'];
// Words dropped when they lead a command: grouping, negation and the shell's reserved words that
// precede a command (`fi`, `done`, `esac` end one and run nothing, so they stay harmless words).
const RESERVED_LEADS = new Set([
  '{',
  '}',
  '(',
  ')',
  '!',
  'if',
  'then',
  'else',
  'elif',
  'while',
  'until',
  'do',
  'time',
]);
const REDIRECT = /^(\d*)(>>|>\||>&|>|<<<|<<-|<<|<>|<&|<)/;

/**
 * @typedef {{text: string, dynamic: boolean, quoted: boolean, glob: boolean}} Word
 * @typedef {{op: string, target: Word}} Redirect
 * @typedef {{words: Word[], assigns: Word[], redirects: Redirect[], sep: string}} Command
 * @typedef {{commands: Command[], subs: string[], opaque: string[]}} Parsed
 */

/**
 * Parses `src`. `subs` holds the text of each $(…), <(…) and >(…) (one level), and `opaque`
 * the reasons the parse can't be trusted (backticks, nested substitutions, an unclosed quote).
 * @param {string} src
 * @returns {Parsed}
 */
export function parse(src) {
  /** @type {Command[]} */
  const commands = [];
  const subs = [];
  const opaque = [];
  /** @type {{delimiter: string, strip: boolean}[]} */
  let heredocs = [];
  let cur = newCommand('');
  /** @type {Word | null} */
  let word = null;
  let redirectOp = '';
  let i = 0;

  const startWord = () => (word ??= { text: '', dynamic: false, quoted: false, glob: false });
  const endWord = () => {
    if (!word) return;
    const w = word;
    word = null;
    if (/\{[^{}]*,[^{}]*\}/.test(w.text) && !w.quoted) {
      w.dynamic = true; // brace expansion
      w.brace = true;
    }
    if (redirectOp) {
      if (redirectOp === '<<' || redirectOp === '<<-') {
        heredocs.push({ delimiter: w.text, strip: redirectOp === '<<-' });
      }
      cur.redirects.push({ op: redirectOp, target: w });
      redirectOp = '';
      return;
    }
    if (!w.quoted && cur.words.length === 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text)) {
      cur.assigns.push(w);
      return;
    }
    // Grouping and reserved words that open a command's body: the word after them is the
    // command (`if true; then ssh h; fi` runs ssh, not "then").
    if (!w.quoted && cur.words.length === 0 && RESERVED_LEADS.has(w.text)) return;
    cur.words.push(w);
  };
  const endCommand = (sep) => {
    endWord();
    if (cur.words.length || cur.assigns.length || cur.redirects.length) commands.push(cur);
    cur = newCommand(sep);
  };
  // Reads a balanced (…) starting just after the "(", returning [inner, index after ")"].
  const readParens = (from) => {
    let depth = 1;
    let j = from;
    let q = '';
    while (j < src.length) {
      const c = src[j];
      if (q) {
        if (c === '\\' && q === '"') j++;
        else if (c === q) q = '';
      } else if (c === "'" || c === '"') q = c;
      else if (c === '\\') j++;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) return [src.slice(from, j), j + 1];
      j++;
    }
    opaque.push('an unclosed $(');
    return [src.slice(from), src.length];
  };
  const substitution = (from) => {
    const [inner, next] = readParens(from);
    if (/\$\(|`|<\(|>\(/.test(inner)) opaque.push('a nested command substitution');
    subs.push(inner);
    return next;
  };
  // Handles a "$" at src[i]; returns the index after what it consumed.
  const dollar = (j) => {
    const w = startWord();
    const n = src[j + 1];
    if (n === '(' && src[j + 2] === '(') {
      const [, next] = readParens(j + 2);
      w.dynamic = true;
      return src[next] === ')' ? next + 1 : next;
    }
    if (n === '(') {
      w.dynamic = true;
      return substitution(j + 2);
    }
    if (n === "'") {
      // $'…' (ANSI-C quoting): taken literally, escapes dropped.
      const close = src.indexOf("'", j + 2);
      w.quoted = true;
      w.text += src.slice(j + 2, close < 0 ? src.length : close).replace(/\\(.)/g, '$1');
      return close < 0 ? src.length : close + 1;
    }
    if (n === '{') {
      const close = src.indexOf('}', j + 2);
      w.dynamic = true;
      return close < 0 ? src.length : close + 1;
    }
    if (n !== undefined && /[A-Za-z0-9_?@*#$!-]/.test(n)) {
      w.dynamic = true;
      let k = j + 1;
      if (/[A-Za-z_]/.test(n)) while (k < src.length && /[A-Za-z0-9_]/.test(src[k])) k++;
      else k++;
      return k;
    }
    w.text += '$';
    return j + 1;
  };

  while (i < src.length) {
    const c = src[i];
    if (c === '\n') {
      endCommand('\n');
      i++;
      if (heredocs.length) {
        i = skipHeredocs(src, i, heredocs);
        heredocs = [];
      }
      continue;
    }
    if (c === ' ' || c === '\t') {
      endWord();
      i++;
      continue;
    }
    if (c === '#' && !word) {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '\\') {
      if (src[i + 1] === '\n') {
        i += 2;
        continue;
      }
      startWord().text += src[i + 1] ?? '';
      word.quoted = true;
      i += 2;
      continue;
    }
    if (c === "'") {
      const close = src.indexOf("'", i + 1);
      const w = startWord();
      w.quoted = true;
      if (close < 0) {
        opaque.push('an unclosed quote');
        w.text += src.slice(i + 1);
        i = src.length;
      } else {
        w.text += src.slice(i + 1, close);
        i = close + 1;
      }
      continue;
    }
    if (c === '"') {
      const w = startWord();
      w.quoted = true;
      i++;
      while (i < src.length && src[i] !== '"') {
        const d = src[i];
        if (d === '\\' && i + 1 < src.length) {
          w.text += '$`"\\\n'.includes(src[i + 1]) ? src[i + 1] : d + src[i + 1];
          i += 2;
        } else if (d === '$') {
          i = dollar(i);
        } else if (d === '`') {
          const close = src.indexOf('`', i + 1);
          opaque.push('backticks');
          subs.push(src.slice(i + 1, close < 0 ? src.length : close));
          w.dynamic = true;
          i = close < 0 ? src.length : close + 1;
        } else {
          w.text += d;
          i++;
        }
      }
      if (i >= src.length) opaque.push('an unclosed quote');
      i++;
      continue;
    }
    if (c === '`') {
      const close = src.indexOf('`', i + 1);
      opaque.push('backticks');
      subs.push(src.slice(i + 1, close < 0 ? src.length : close));
      startWord().dynamic = true;
      i = close < 0 ? src.length : close + 1;
      continue;
    }
    if (c === '$') {
      i = dollar(i);
      continue;
    }
    if ((c === '<' || c === '>') && src[i + 1] === '(' && !word) {
      startWord().dynamic = true;
      i = substitution(i + 2);
      continue;
    }
    if (c === '&' && src[i + 1] === '>' && !word) {
      endWord();
      const op = src[i + 2] === '>' ? '&>>' : '&>';
      redirectOp = op;
      i += op.length;
      continue;
    }
    if (c === '<' || c === '>') {
      // A redirection, possibly with a leading fd number already read as the word.
      const fd = word && !word.quoted && /^\d+$/.test(word.text) ? word.text : '';
      const m = REDIRECT.exec(fd + src.slice(i));
      if (m) {
        if (fd) word = null;
        else endWord();
        const op = m[2];
        i += m[0].length - fd.length;
        // ">&2", "2>&1": a fd duplication, not a file.
        if ((op === '>&' || op === '<&') && /^[\d-]/.test(src[i] ?? '')) {
          while (i < src.length && /[\d-]/.test(src[i])) i++;
          continue;
        }
        redirectOp = op === '>&' ? '>' : op;
        continue;
      }
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (op) {
      endCommand(op);
      i += op.length;
      continue;
    }
    if (c === ')' || (c === '(' && !word)) {
      endCommand(c);
      i++;
      continue;
    }
    const w = startWord();
    if (c === '~' && w.text === '' && !w.quoted && (src[i + 1] === '/' || isBreak(src[i + 1]))) {
      w.text += homedir();
      i++;
      continue;
    }
    if (!w.quoted && '*?['.includes(c)) w.glob = true;
    w.text += c;
    i++;
  }
  endCommand('');
  return { commands, subs, opaque };
}

function newCommand(sep) {
  return { words: [], assigns: [], redirects: [], sep };
}

function isBreak(c) {
  return c === undefined || ' \t\n;&|)'.includes(c);
}

function skipHeredocs(src, from, heredocs) {
  let i = from;
  for (const { delimiter, strip } of heredocs) {
    while (i < src.length) {
      const end = src.indexOf('\n', i);
      const line = src.slice(i, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end + 1;
      if ((strip ? line.replace(/^\t+/, '') : line) === delimiter) break;
    }
  }
  return i;
}

// Prefix commands that run the rest of their words as a command.
const WRAPPERS = {
  env: { flags: ['-i', '--ignore-environment', '-0'], valued: ['-u', '--unset', '-C', '--chdir'] },
  command: { flags: ['-p'], valued: [] },
  builtin: { flags: [], valued: [] },
  exec: { flags: ['-c', '-l'], valued: ['-a'] },
  nohup: { flags: [], valued: [] },
  time: { flags: ['-p'], valued: [] },
  nice: { flags: [], valued: ['-n'] },
  stdbuf: { flags: [], valued: ['-i', '-o', '-e'] },
  sudo: { flags: ['-E', '-H', '-n', '-k'], valued: ['-u', '-g'] },
  xargs: {
    flags: ['-0', '-r', '-t', '-p', '-x'],
    valued: ['-I', '-n', '-L', '-P', '-d', '-s', '-a'],
  },
  setsid: { flags: ['-f', '-w', '-c', '--fork', '--wait'], valued: [] },
  flock: { flags: ['-s', '-x', '-n', '-u', '-o'], valued: ['-w', '-E', '-c'], positional: 1 },
  watch: { flags: ['-t', '-b', '-e', '-g', '-x', '-d'], valued: ['-n', '--interval'] },
  chronic: { flags: [], valued: [] },
  npx: { flags: ['-y', '--yes', '-q'], valued: ['-p', '--package'] },
  pnpx: { flags: [], valued: [] },
  timeout: {
    flags: ['--preserve-status', '--foreground', '-v'],
    valued: ['-k', '-s'],
    positional: 1,
  },
};

/**
 * Strips prefix commands (`env X=1`, `sudo`, `timeout 5`, …): returns the words of the command
 * actually run, plus any assignments `env` added.
 * @param {Word[]} words
 * @returns {{words: Word[], assigns: Word[]}}
 */
export function unwrap(words) {
  let ws = words;
  const assigns = [];
  let viaXargs = false;
  for (;;) {
    const name = basename(ws[0]?.text ?? '');
    // pnpm exec / npm exec / yarn exec / pnpm dlx run their operand as a command.
    if (
      ['pnpm', 'npm', 'yarn'].includes(name) &&
      ['exec', 'dlx', 'x'].includes(ws[1]?.text ?? '')
    ) {
      ws = ws.slice(2);
      while (ws[0]?.text.startsWith('-')) ws = ws.slice(1);
      continue;
    }
    if (name === 'env') {
      const s = ws.findIndex(
        (x) => x.text === '-S' || x.text === '--split-string' || /^-S./.test(x.text),
      );
      if (s > 0) {
        const t = ws[s].text;
        const script = t === '-S' || t === '--split-string' ? (ws[s + 1]?.text ?? '') : t.slice(2);
        return { words: ws, assigns, viaXargs, script };
      }
    }
    if (name === 'xargs') viaXargs = true;
    const w = WRAPPERS[name];
    if (!w) return { words: ws, assigns, viaXargs };
    let i = 1;
    let positional = w.positional ?? 0;
    while (i < ws.length) {
      const t = ws[i].text;
      if (w.valued.includes(t)) i += 2;
      else if (t.startsWith('-') && t !== '-') i++;
      else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) && basename(ws[0].text) === 'env') {
        assigns.push(ws[i]);
        i++;
      } else if (positional > 0) {
        positional--;
        i++;
      } else break;
    }
    ws = ws.slice(i);
    if (!ws.length) return { words: ws, assigns, viaXargs };
  }
}

export function basename(p) {
  const s = p.replace(/\/+$/, '');
  return s.slice(s.lastIndexOf('/') + 1);
}

/** Resolves `p` against `base`, expanding nothing (the parser already expanded `~`). */
export function resolvePath(base, p) {
  return isAbsolute(p) ? resolve(p) : resolve(base, p);
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/**
 * The inner script of `sh -c '…'` / `bash -lc "…"` or `eval …`, or null.
 * @param {Word[]} words
 * @returns {string | null}
 */
export function innerScript(words) {
  const program = basename(words[0]?.text ?? '');
  if (program === 'eval')
    return words
      .slice(1)
      .map((w) => w.text)
      .join(' ');
  if (!SHELLS.has(program)) return null;
  for (let i = 1; i < words.length; i++) {
    const t = words[i].text;
    if (/^-[a-z]*c[a-z]*$/.test(t)) return words[i + 1]?.text ?? '';
    if (!t.startsWith('-')) return null;
  }
  return null;
}

/**
 * Walks every command in `src`, including those inside `sh -c`, `eval` and $(…) (each tagged
 * `nested`), tracking `cd` so each command knows the directory it runs in (null when unknown).
 * @param {string} src
 * @param {string} cwd
 * @returns {{commands: {words: Word[], assigns: Word[], redirects: Redirect[], cwd: string | null, nested: boolean}[], opaque: string[], texts: string[], envChange: boolean, envNames: string[], envUnknown: boolean}}
 */
export function walk(src, cwd) {
  const out = [];
  const opaque = [];
  const texts = [src];
  let envChange = false;
  // The names an assignment or export on the line sets (envNames), or envUnknown when the guard
  // can't tell which (source, set -a, a computed name).
  const envNames = [];
  let envUnknown = false;
  const nameOf = (w) => (w.dynamic ? null : w.text.replace(/=.*/s, ''));
  const visit = (text, dir, nested, depth) => {
    const p = parse(text);
    opaque.push(...p.opaque);
    let here = dir;
    let moved = false;
    for (const c of p.commands) {
      // A cd's effect is certain only through an && chain: after a ";", "|", "&", "||" or a
      // subshell, the cd may have failed, run in a subshell, or not run at all.
      if (moved && c.sep !== '&&') here = null;
      const { words, assigns, viaXargs, script } = unwrap(c.words);
      const all = [...c.assigns, ...assigns];
      const program = words[0]?.text ?? '';
      if (program === 'cd' || program === 'pushd') {
        const arg = words.find((w, i) => i > 0 && !w.text.startsWith('-'));
        moved = true;
        if (['||', '|', '&', '(', ')', '|&'].includes(c.sep)) here = null;
        else if (!arg) here = words.length > 1 ? null : homedir();
        else if (arg.dynamic || here === null) here = null;
        else here = resolvePath(here, arg.text);
        continue;
      }
      if (!words.length && all.length) {
        envChange = true;
        for (const w of all) {
          const n = nameOf(w);
          if (n === null) envUnknown = true;
          else envNames.push(n);
        }
      }
      if (['export', 'declare', 'typeset', 'local'].includes(program)) {
        envChange = true;
        for (const w of words.slice(1)) {
          if (w.text.startsWith('-')) continue;
          const n = nameOf(w);
          if (n === null) envUnknown = true;
          else envNames.push(n);
        }
      }
      if (['source', '.'].includes(program)) {
        envChange = true;
        envUnknown = true;
      }
      if (
        program === 'set' &&
        words.some((w) => /^-[A-Za-z]*a/.test(w.text) || w.text === 'allexport')
      ) {
        envChange = true;
        envUnknown = true;
      }
      out.push({ words, assigns: all, redirects: c.redirects, cwd: here, nested, viaXargs });
      if (script !== undefined) {
        texts.push(script);
        if (depth < 3) visit(script, here, true, depth + 1);
      }
      // find -exec / -execdir / -ok run the words up to ";" or "+" as a command.
      if (basename(program) === 'find') {
        for (let i = 1; i < words.length; i++) {
          if (!/^-(exec|execdir|ok|okdir)$/.test(words[i].text)) continue;
          const end = words.findIndex((w, k) => k > i && (w.text === ';' || w.text === '+'));
          const run = words.slice(i + 1, end < 0 ? words.length : end);
          const placeholder = run.some((w) => w.text.includes('{}'));
          out.push({
            words: run,
            assigns: [],
            redirects: [],
            cwd: here,
            nested: true,
            viaXargs: placeholder,
          });
        }
      }
      if (SHELLS.has(basename(program)) && innerScript(words) === null) {
        if (!words.slice(1).some((w) => !w.text.startsWith('-')))
          opaque.push('a shell reading its script from stdin');
      }
      const inner = innerScript(words);
      if (inner !== null) {
        texts.push(inner);
        if (depth < 3) visit(inner, here, true, depth + 1);
        else opaque.push('scripts nested too deeply');
      }
    }
    for (const s of p.subs) {
      texts.push(s);
      if (depth < 3) visit(s, here, true, depth + 1);
    }
  };
  visit(src, cwd, false, 0);
  return { commands: out, opaque, texts, envChange, envNames, envUnknown };
}

// Commands whose operands are files they write (or delete, move, or change the mode of).
const WRITERS = {
  tee: 'all',
  rm: 'all',
  rmdir: 'all',
  unlink: 'all',
  touch: 'all',
  truncate: 'all',
  shred: 'all',
  mkdir: 'all',
  chmod: 'rest',
  chown: 'rest',
  chgrp: 'rest',
  mv: 'all',
  cp: 'target',
  ln: 'target',
  install: 'target',
  rsync: 'target',
  sed: 'in-place',
  perl: 'in-place',
};

/**
 * The files a parsed command writes, as far as the guards can see. `paths` are absolute;
 * `unknown` is true when a write's target couldn't be evaluated; `writes` is true when the
 * command writes anything at all (for the read-only guard).
 * @param {{words: Word[], redirects: Redirect[], cwd: string | null}} cmd
 */
export function writeTargets(cmd) {
  const paths = [];
  const unknownTexts = [];
  let unknown = false;
  let writes = false;
  const add = (w) => {
    writes = true;
    if (w.dynamic || cmd.cwd === null) {
      unknown = true;
      unknownTexts.push(w.text);
    } else paths.push(resolvePath(cmd.cwd, w.text));
  };
  for (const r of cmd.redirects) {
    if (!/>/.test(r.op)) continue;
    if (/^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/.test(r.target.text)) continue;
    add(r.target);
  }
  const program = basename(cmd.words[0]?.text ?? '');
  const kind = WRITERS[program];
  if (program === 'dd') {
    for (const w of cmd.words.slice(1))
      if (w.text.startsWith('of=')) add({ ...w, text: w.text.slice(3) });
  }
  if (!kind) return { paths, unknown, unknownTexts, writes };
  if (cmd.viaXargs) {
    // xargs appends operands the guard can't see.
    writes = true;
    unknown = true;
    unknownTexts.push('');
  }
  const operands = cmd.words.slice(1).filter((w) => !w.text.startsWith('-') || w.text === '-');
  if (kind === 'in-place') {
    if (!cmd.words.some((w) => /^-[a-zA-Z]*i/.test(w.text) || w.text.startsWith('--in-place'))) {
      return { paths, unknown, unknownTexts, writes };
    }
    operands.forEach(add);
  } else if (kind === 'all') operands.forEach(add);
  else if (kind === 'rest') {
    // chmod -x f: the mode (or owner) is the first operand, and may itself start with "-".
    const args = cmd.words
      .slice(1)
      .filter((w) => !/^-(R|v|f|c|h|H|L|P)+$/.test(w.text) && !w.text.startsWith('--'));
    args.slice(1).forEach(add);
  } else if (kind === 'target') {
    const t = cmd.words.findIndex((w) => w.text === '-t' || w.text === '--target-directory');
    if (t > 0 && cmd.words[t + 1]) add(cmd.words[t + 1]);
    else if (operands.length) add(operands[operands.length - 1]);
  }
  return { paths, unknown, unknownTexts, writes };
}
