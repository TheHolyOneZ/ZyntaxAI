#!/usr/bin/env node
// strip-comments.mjs — removes comments from Rust / TypeScript / JavaScript / CSS / HTML sources without changing the code.
//
// Usage: node strip-comments.mjs [--dry-run] [--no-tidy] [--skip <dir>]... [path...]   (default path: .)
//
// - TS/TSX/JS/JSX are parsed with the TypeScript compiler (resolved from the target project or this script's folder),
//   so strings, template literals, regex literals and JSX text are never touched. `{/* … */}` in JSX is removed whole.
// - Rust is lexed by hand: nested block comments, doc comments, raw strings (r#"…"#), byte/C strings, chars vs lifetimes.
// - Tool directives stay: @ts-*, eslint-*, prettier-ignore, /// <reference>, #__PURE__, @vite-ignore, … and JSDoc types in JS files.
// - Tidy (on by default): drops lines that held only comments, trailing whitespace, runs of blank lines (max one)
//   and blank lines right after an opening or before a closing bracket. Only whitespace between tokens is changed.
// - Every rewritten file is lexed again and compared token by token with the original; on any mismatch it is left untouched.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const SKIP_DIRS = ["node_modules", ".git", "target", "dist", "dist-ssr", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", "vendor"];
const RUST = /\.rs$/;
const SCRIPT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const PLAIN_JS = /\.(js|jsx|mjs|cjs)$/;
const CSS = /\.css$/;
const HTML = /\.html?$/;
const KEEP = /^(?:\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b|\/[/*][\s*!]*(?:@ts-|eslint-|eslint\s|global\s|globals\s|prettier-ignore|istanbul\s|c8\s|v8\s|@vite-ignore|webpackChunkName|webpackIgnore|webpackMode|#__PURE__|@__PURE__|#__NO_SIDE_EFFECTS__|@__NO_SIDE_EFFECTS__|@jsx|@refresh|biome-ignore|deno-lint-ignore|deno-fmt-ignore|oxlint-))/;
const KEEP_JSDOC_TYPES = /^\/\*\*[\s\S]*@(?:type|typedef|param|returns?|template|satisfies|import|callback|enum|this|extends|implements|overload)\b/;

class Skip extends Error {}

function parseArgs(argv) {
  const o = { dry: false, tidy: true, skip: new Set(SKIP_DIRS), paths: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run" || a === "-n") o.dry = true;
    else if (a === "--no-tidy") o.tidy = false;
    else if (a === "--skip") o.skip.add(argv[++i]);
    else if (a === "-h" || a === "--help") {
      console.log("node strip-comments.mjs [--dry-run] [--no-tidy] [--skip <dir>]... [path...]");
      process.exit(0);
    } else o.paths.push(a);
  }
  if (!o.paths.length) o.paths.push(".");
  return o;
}

function collectFiles(p, skip, self, out) {
  const st = fs.statSync(p);
  if (st.isDirectory()) {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      if (e.isDirectory() && skip.has(e.name)) continue;
      if (e.isSymbolicLink()) continue;
      collectFiles(path.join(p, e.name), skip, self, out);
    }
  } else if ((RUST.test(p) || SCRIPT.test(p) || CSS.test(p) || HTML.test(p)) && !/\.min\.(js|css)$/.test(p) && path.resolve(p) !== self) out.push(p);
  return out;
}

function loadTypeScript(roots) {
  const bases = [...roots.map((r) => path.resolve(r, "noop.js")), path.join(process.cwd(), "noop.js"), fileURLToPath(import.meta.url)];
  for (const b of bases) {
    try {
      return createRequire(b)("typescript");
    } catch {}
  }
  return null;
}

// ---------- shared rendering ----------

const tok = (s, e, extra = {}) => ({ t: "tok", s, e, ...extra });

function lineIndent(text, at) {
  const ls = text.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(text.slice(ls, at + 1))[0];
}

function renderTrivia(text, group, prev, next, tidy, eol, plain) {
  const s = group[0].s;
  const e = group[group.length - 1].e;
  const raw = text.slice(s, e);
  const hasComment = group.some((g) => g.t === "com");
  if (!hasComment && !tidy) return raw;
  const atEnd = !next || next.eof;
  if (!raw.includes("\n")) {
    if (!hasComment) return raw;
    if (!prev || atEnd) return "";
    if (plain) {
      const ws = group.find((g) => g.t === "ws");
      return ws ? text.slice(ws.s, ws.e) : "";
    }
    if (group[0].t === "ws" && group[group.length - 1].t === "ws") return text.slice(group[0].s, group[0].e);
    const a = text[prev.e - 1];
    const b = text[next.s];
    return /[([{,;]/.test(a) || /[)\]},;]/.test(b) ? "" : " ";
  }
  if (atEnd) return prev ? eol : "";
  let shadow = "";
  for (const g of group) {
    const part = text.slice(g.s, g.e).replace(/\r/g, "");
    shadow += g.t === "com" ? "X".repeat(part.length) : part;
  }
  const lines = shadow.split("\n");
  let indent;
  if (lines.length === 1) indent = prev ? lineIndent(text, prev.s) : "";
  else indent = /^[ \t]*/.exec(lines[lines.length - 1])[0];
  if (!prev) return indent;
  let blank = 0;
  for (let i = 1; i < lines.length - 1; i++) if (lines[i].trim() === "") blank++;
  let max = Infinity;
  if (tidy) max = /[{([]$/.test(text.slice(prev.s, prev.e)) || /^[})\]]/.test(text.slice(next.s, next.e)) ? 0 : 1;
  return eol.repeat(1 + Math.min(blank, max)) + indent;
}

function render(text, pieces, tidy, plain = false) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const live = pieces.filter((p) => !p.drop);
  let out = "";
  let prev = null;
  for (let i = 0; i < live.length; ) {
    const p = live[i];
    if (p.t === "tok") {
      out += text.slice(p.s, p.e);
      if (!p.eof) prev = p;
      i++;
      continue;
    }
    const group = [];
    while (i < live.length && live[i].t !== "tok") group.push(live[i++]);
    out += renderTrivia(text, group, prev, live[i] ?? null, tidy, eol, plain);
  }
  return out;
}

// ---------- Rust ----------

const isIdStart = (c) => /[A-Za-z_]/.test(c) || c > "\x7f";
const isId = (c) => /[A-Za-z0-9_]/.test(c) || c > "\x7f";

function lexRust(text) {
  const pieces = [];
  let i = 0;
  const n = text.length;
  if (text.charCodeAt(0) === 0xfeff) pieces.push(tok(0, ++i));
  const quoted = (j) => {
    for (j++; j < n; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === '"') return j + 1;
    }
    throw new Skip("unterminated string");
  };
  while (i < n) {
    const c = text[i];
    const s = i;
    if (/\s/.test(c)) {
      while (i < n && /\s/.test(text[i])) i++;
      pieces.push({ t: "ws", s, e: i });
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < n && text[i] !== "\n") i++;
      if (text[i - 1] === "\r") i--;
      pieces.push({ t: "com", s, e: i });
    } else if (c === "/" && text[i + 1] === "*") {
      let depth = 0;
      do {
        if (text[i] === "/" && text[i + 1] === "*") (depth++, (i += 2));
        else if (text[i] === "*" && text[i + 1] === "/") (depth--, (i += 2));
        else i++;
      } while (depth > 0 && i < n);
      if (depth > 0) throw new Skip("unterminated block comment");
      pieces.push({ t: "com", s, e: i });
    } else if (c === '"') {
      i = quoted(i);
      pieces.push(tok(s, i));
    } else if (c === "'") {
      if (text[i + 1] === "\\") {
        let j = i + 3;
        while (j < n && text[j] !== "'" && text[j] !== "\n") j++;
        if (text[j] !== "'") throw new Skip("bad char literal");
        i = j + 1;
      } else {
        const cp = text.codePointAt(i + 1);
        const len = cp > 0xffff ? 2 : 1;
        if (text[i + 1 + len] === "'") i += 2 + len;
        else {
          i++;
          while (i < n && isId(text[i])) i++;
        }
      }
      pieces.push(tok(s, i));
    } else if (isIdStart(c)) {
      while (i < n && isId(text[i])) i++;
      const word = text.slice(s, i);
      if ((word === "r" || word === "br" || word === "cr") && (text[i] === '"' || text[i] === "#")) {
        let h = 0;
        while (text[i + h] === "#") h++;
        if (text[i + h] === '"') {
          const close = '"' + "#".repeat(h);
          const end = text.indexOf(close, i + h + 1);
          if (end < 0) throw new Skip("unterminated raw string");
          i = end + close.length;
        } else if (word === "r" && h === 1 && isIdStart(text[i + 1] ?? "")) {
          i++;
          while (i < n && isId(text[i])) i++;
        }
      } else if ((word === "b" || word === "c") && text[i] === '"') i = quoted(i);
      else if (word === "b" && text[i] === "'") {
        const j = text[i + 1] === "\\" ? text.indexOf("'", i + 3) : text.indexOf("'", i + 1);
        if (j < 0) throw new Skip("bad byte literal");
        i = j + 1;
      }
      pieces.push(tok(s, i));
    } else if (/[0-9]/.test(c)) {
      while (i < n && isId(text[i])) i++;
      if (text[i] === "." && /[0-9]/.test(text[i + 1] ?? "")) {
        i++;
        while (i < n && isId(text[i])) i++;
      }
      pieces.push(tok(s, i));
    } else {
      pieces.push(tok(s, ++i));
    }
  }
  return pieces;
}

function rustSig(text, pieces) {
  const live = pieces.filter((p) => !p.drop && !(p.t === "ws"));
  const sig = [];
  for (let k = 0; k < live.length; k++) {
    const p = live[k];
    if (p.t !== "tok") continue;
    const nx = live[k + 1];
    sig.push({ text: text.slice(p.s, p.e), joint: !!nx && nx.t === "tok" && nx.s === p.e });
  }
  return sig;
}

function stripRust(text, tidy) {
  const pieces = lexRust(text);
  const out = render(text, pieces, tidy);
  const after = lexRust(out);
  if (after.some((p) => p.t === "com")) throw new Skip("verification failed: comment left");
  const a = rustSig(text, pieces).filter((x) => x.text);
  const b = rustSig(out, after).filter((x) => x.text);
  const loose = /^[()[\]{},;]$/;
  if (a.length !== b.length) throw new Skip("verification failed: token count changed");
  for (let k = 0; k < a.length; k++) {
    if (a[k].text !== b[k].text) throw new Skip(`verification failed at token ${k}: ${a[k].text} → ${b[k].text}`);
    if (a[k].joint !== b[k].joint && !loose.test(a[k].text) && !loose.test(a[k + 1]?.text ?? ""))
      throw new Skip(`verification failed: spacing changed near "${a[k].text}${a[k + 1]?.text ?? ""}"`);
  }
  return out;
}

// ---------- CSS / HTML ----------

function lexCss(text, start = 0, end = text.length) {
  const pieces = [];
  let i = start;
  while (i < end) {
    const s = i;
    const c = text[i];
    if (/\s/.test(c)) {
      while (i < end && /\s/.test(text[i])) i++;
      pieces.push({ t: "ws", s, e: i });
    } else if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close < 0 || close + 2 > end) throw new Skip("unterminated CSS comment");
      i = close + 2;
      pieces.push({ t: "com", s, e: i });
    } else if (c === '"' || c === "'") {
      for (i++; i < end && text[i] !== c; i++) {
        if (text[i] === "\\") i++;
        if (text[i] === "\n") throw new Skip("unterminated CSS string");
      }
      if (i >= end) throw new Skip("unterminated CSS string");
      pieces.push(tok(s, ++i));
    } else if (/[{}();:,>+~]/.test(c)) {
      pieces.push(tok(s, ++i));
    } else {
      while (i < end && !/[\s"'{}();:,>+~]/.test(text[i]) && !(text[i] === "/" && text[i + 1] === "*")) i++;
      pieces.push(tok(s, i));
    }
  }
  return pieces;
}

function tagEnd(text, i) {
  let quote = null;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i + 1;
  }
  throw new Skip("unterminated tag");
}

function lexTag(text, s, e, pieces) {
  let i = s;
  while (i < e) {
    const at = i;
    if (/\s/.test(text[i])) {
      while (i < e && /\s/.test(text[i])) i++;
      pieces.push({ t: "ws", s: at, e: i });
    } else if (text[i] === '"' || text[i] === "'") {
      const close = text.indexOf(text[i], i + 1);
      i = close + 1;
      pieces.push(tok(at, i));
    } else {
      while (i < e && !/[\s"']/.test(text[i])) i++;
      pieces.push(tok(at, i));
    }
  }
}

function lexHtml(text) {
  const pieces = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const s = i;
    if (/\s/.test(text[i])) {
      while (i < n && /\s/.test(text[i])) i++;
      pieces.push({ t: "ws", s, e: i });
    } else if (text.startsWith("<!--", i)) {
      const close = text.indexOf("-->", i + 4);
      if (close < 0) throw new Skip("unterminated HTML comment");
      i = close + 3;
      pieces.push({ t: "com", s, e: i });
    } else if (text[i] === "<") {
      const e = tagEnd(text, i);
      lexTag(text, s, e, pieces);
      i = e;
      const raw = /^<(script|style)\b/i.exec(text.slice(s, e));
      if (raw && !text.slice(s, e).endsWith("/>")) {
        const closeAt = text.toLowerCase().indexOf("</" + raw[1].toLowerCase(), i);
        if (closeAt < 0) throw new Skip(`unterminated <${raw[1]}>`);
        if (raw[1].toLowerCase() === "style") pieces.push(...lexCss(text, i, closeAt));
        else if (closeAt > i) pieces.push(tok(i, closeAt));
        i = closeAt;
      }
    } else {
      while (i < n && !/\s/.test(text[i]) && text[i] !== "<") i++;
      pieces.push(tok(s, i));
    }
  }
  return pieces;
}

function stripPlain(text, tidy, lex, safeJoin) {
  const pieces = lex(text);
  const out = render(text, pieces, tidy, true);
  const after = lex(out);
  if (after.some((p) => p.t === "com")) throw new Skip("verification failed: comment left");
  const a = rustSig(text, pieces).filter((x) => x.text);
  const b = rustSig(out, after).filter((x) => x.text);
  if (a.length !== b.length) throw new Skip("verification failed: token count changed");
  for (let k = 0; k < a.length; k++) {
    if (a[k].text !== b[k].text) throw new Skip(`verification failed at token ${k}: ${a[k].text} → ${b[k].text}`);
    if (a[k].joint !== b[k].joint && !safeJoin(a[k].text, a[k + 1]?.text ?? ""))
      throw new Skip(`verification failed: removing a comment would join "${a[k].text}" and "${a[k + 1]?.text ?? ""}"`);
  }
  return out;
}

// ---------- TypeScript / JavaScript ----------

function scriptKind(ts, f) {
  if (/\.tsx$/.test(f)) return ts.ScriptKind.TSX;
  if (/\.jsx$/.test(f)) return ts.ScriptKind.JSX;
  if (PLAIN_JS.test(f)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function parseTs(ts, text, file) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(ts, file));
  const leaves = [];
  const empties = [];
  const K = ts.SyntaxKind;
  (function walk(nd) {
    if (nd.kind >= K.FirstJSDocNode && nd.kind <= K.LastJSDocNode) return;
    if (nd.kind < K.FirstNode) return void leaves.push(nd);
    if (ts.isJsxExpression(nd) && !nd.expression && !nd.dotDotDotToken && (ts.isJsxElement(nd.parent) || ts.isJsxFragment(nd.parent)))
      empties.push(nd);
    for (const ch of nd.getChildren(sf)) walk(ch);
  })(sf);
  return { sf, leaves, empties, diags: sf.parseDiagnostics?.length ?? 0 };
}

function jsxNorm(s) {
  const lines = s.split(/\r\n|\r|\n/);
  if (lines.length === 1) return s;
  let r = "";
  lines.forEach((line, i) => {
    let l = line.replace(/\t/g, " ");
    if (i > 0) l = l.replace(/^ +/, "");
    if (i < lines.length - 1) l = l.replace(/ +$/, "");
    if (l) r += (r ? " " : "") + l;
  });
  return r;
}

function piecesTs(ts, text, file) {
  const { sf, leaves, empties, diags } = parseTs(ts, text, file);
  if (diags) throw new Skip("file has syntax errors");
  const jsFile = PLAIN_JS.test(file);
  const pieces = [];
  let cur = 0;
  if (text.charCodeAt(0) === 0xfeff) pieces.push(tok(0, ++cur));
  if (text.startsWith("#!", cur)) {
    const e = text.indexOf("\n", cur);
    pieces.push(tok(cur, e < 0 ? text.length : e));
    cur = e < 0 ? text.length : e;
  }
  const trivia = (s, e) => {
    let i = s;
    while (i < e) {
      const at = i;
      if (/[\s﻿]/.test(text[i])) {
        while (i < e && /[\s﻿]/.test(text[i])) i++;
        pieces.push({ t: "ws", s: at, e: i });
        continue;
      }
      if (text.startsWith("//", i)) {
        while (i < e && text[i] !== "\n") i++;
        if (text[i - 1] === "\r") i--;
      } else if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        if (end < 0 || end + 2 > e) throw new Skip("unterminated comment");
        i = end + 2;
      } else throw new Skip("unexpected trivia");
      const body = text.slice(at, i);
      if (KEEP.test(body) || (jsFile && KEEP_JSDOC_TYPES.test(body))) pieces.push(tok(at, i, { kept: true }));
      else pieces.push({ t: "com", s: at, e: i });
    }
  };
  for (const leaf of leaves) {
    const pos = Math.max(leaf.pos, cur);
    if (pos !== cur) throw new Skip("token stream is not contiguous");
    const jsx = leaf.kind === ts.SyntaxKind.JsxText;
    const start = jsx ? pos : Math.max(leaf.getStart(sf), pos);
    if (start > cur) trivia(cur, start);
    pieces.push(tok(start, leaf.end, { kind: leaf.kind, jsx, eof: leaf.kind === ts.SyntaxKind.EndOfFileToken }));
    cur = leaf.end;
  }
  if (cur !== text.length) throw new Skip("token stream does not cover the file");

  for (const ex of empties) {
    const s = ex.getStart(sf);
    const inside = pieces.filter((p) => p.s >= s && p.e <= ex.end);
    if (inside.some((p) => p.kept)) continue;
    const idx = pieces.indexOf(inside[0]);
    const before = pieces[idx - 1];
    const after = pieces[idx + inside.length];
    if (before?.jsx && after?.jsx) {
      const a = text.slice(before.s, before.e);
      const b = text.slice(after.s, after.e);
      const trimmed = /\n[ \t]*$/.test(a) && /^[ \t]*\r?\n/.test(b) ? a.replace(/\r?\n[ \t]*$/, "") : a;
      if (jsxNorm(a) + jsxNorm(b) !== jsxNorm(trimmed + b) || jsxNorm(trimmed) !== jsxNorm(a)) continue;
      before.e -= a.length - trimmed.length;
    }
    for (const p of inside) p.drop = true;
  }
  return pieces;
}

function tsSig(text, pieces) {
  const sig = [];
  const kept = [];
  let jsx = null;
  for (const p of pieces) {
    if (p.drop || p.t !== "tok") continue;
    if (p.kept) {
      kept.push(text.slice(p.s, p.e));
      continue;
    }
    if (p.jsx) {
      jsx = (jsx ?? "") + jsxNorm(text.slice(p.s, p.e));
      continue;
    }
    if (jsx !== null) (sig.push("jsx:" + jsx), (jsx = null));
    if (p.kind !== undefined) sig.push(p.kind + ":" + text.slice(p.s, p.e));
  }
  if (jsx !== null) sig.push("jsx:" + jsx);
  return { sig, kept };
}

function stripTs(ts, text, file, tidy) {
  const pieces = piecesTs(ts, text, file);
  const out = render(text, pieces, tidy);
  let after;
  try {
    after = piecesTs(ts, out, file);
  } catch (e) {
    throw new Skip("verification failed: " + e.message);
  }
  if (after.some((p) => p.t === "com" || p.drop)) throw new Skip("verification failed: comment left");
  const a = tsSig(text, pieces);
  const b = tsSig(out, after);
  if (a.kept.join("\0") !== b.kept.join("\0")) throw new Skip("verification failed: directive comments changed");
  if (a.sig.length !== b.sig.length) throw new Skip("verification failed: token count changed");
  for (let k = 0; k < a.sig.length; k++)
    if (a.sig[k] !== b.sig[k]) throw new Skip(`verification failed at token ${k}: ${a.sig[k]} → ${b.sig[k]}`);
  return out;
}

// ---------- main ----------

const opts = parseArgs(process.argv.slice(2));
const self = fileURLToPath(import.meta.url);
const files = opts.paths.flatMap((p) => collectFiles(p, opts.skip, self, []));
const ts = files.some((f) => SCRIPT.test(f)) ? loadTypeScript(opts.paths) : null;
if (files.some((f) => SCRIPT.test(f)) && !ts) {
  console.error("TypeScript is needed for .ts/.tsx/.js files: run this inside a project that has `typescript` installed.");
  process.exit(2);
}

let changed = 0;
let removedBytes = 0;
const failed = [];
for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  let out;
  try {
    if (RUST.test(f)) out = stripRust(text, opts.tidy);
    else if (CSS.test(f)) out = stripPlain(text, opts.tidy, (t) => lexCss(t), (a, b) => /[{}();:,>+~]$/.test(a) || /^[{}();:,>+~]/.test(b));
    else if (HTML.test(f)) out = stripPlain(text, opts.tidy, lexHtml, (a, b) => a.endsWith(">") || b.startsWith("<"));
    else out = stripTs(ts, text, f, opts.tidy);
  } catch (e) {
    if (!(e instanceof Skip)) throw e;
    failed.push(`${f}: ${e.message}`);
    continue;
  }
  if (out === text) continue;
  changed++;
  removedBytes += text.length - out.length;
  console.log(`${opts.dry ? "would clean" : "cleaned"}  ${f}  (${text.length - out.length >= 0 ? "-" : "+"}${Math.abs(text.length - out.length)} chars)`);
  if (!opts.dry) fs.writeFileSync(f, out);
}
console.log(`\n${files.length} files scanned, ${changed} ${opts.dry ? "would change" : "changed"} (${removedBytes} chars removed), ${failed.length} skipped.`);
for (const m of failed) console.error("  skipped " + m);
process.exit(failed.length ? 1 : 0);
