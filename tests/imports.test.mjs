// The other tests run the files of a screen as one script: a forgotten import passes them and breaks the real window.
// This one reads each file by itself. Scopes are not followed: a name declared somewhere in a file counts for all of it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";

const LANGUAGE = new Set(("as async await break case catch class const continue default delete do else export extends false finally for from function get if "
  + "import in instanceof let new null of return set static super switch this throw true try typeof undefined var void while yield").split(" "));
// What Herdr gives without an import. A new one goes here.
const GLOBALS = new Set(("Array Boolean Date Error Infinity JSON Map Math NaN Number Object Promise RegExp Set String Symbol WeakMap WeakSet "
  + "URL decodeURIComponent encodeURIComponent globalThis localStorage parseInt window").split(" "));
const isWord = token => /^[\p{L}$_]/u.test(token ?? "");

// The code as words and signs. Comments go, a number or a regular expression is 0, a string starts with a quote.
// What a template computes is kept, between brackets.
function tokens(code) {
  const out = [], braces = [];
  const template = i => { // reads its text, up to its end or the next ${
    for (; code[i] !== "`"; i++) {
      if (code[i] === "\\") i++;
      else if (code.startsWith("${", i)) { braces.push("template"); out.push("+", "("); return i + 2; }
    }
    return i + 1;
  };
  for (let i = 0; i < code.length;) {
    const rest = /\s+|\/\/.*|\/\*[^]*?\*\/|[\p{L}$_#][\p{L}\p{N}$_]*|\d[\w.]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\.\.\.|=>|\?\.(?!\d)|[^]/uy;
    rest.lastIndex = i;
    const [found] = rest.exec(code), last = out.at(-1);
    i += found.length;
    if (/^(?:\s|\/[/*])/.test(found)) continue;
    if (found === "/" && !(isWord(last) && !/^(?:return|typeof|case)$/.test(last)) && !/^[)\]0"]/.test(last)) {
      const regex = /(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\/[a-z]*/y;
      regex.lastIndex = i;
      i += regex.exec(code)[0].length;
      out.push("0");
    } else if (found === "`") { out.push('"'); i = template(i); }
    else if (found === "}" && braces.pop() === "template") { out.push(")"); i = template(i); }
    else {
      if (found === "{") braces.push(found);
      out.push(/^\d/.test(found) ? "0" : found);
    }
  }
  return out;
}

function read(code) {
  const all = tokens(code), close = new Map(), start = new Map(), open = [];
  all.forEach((token, i) => {
    if (/^[([{]$/.test(token)) open.push(i);
    else if (/^[)\]}]$/.test(token)) { start.set(i, open.at(-1)); close.set(open.pop(), i); }
  });
  const file = { imports: [], exports: new Set(), used: new Set() }, declared = new Set(), names = new Set(); // names: words that name nothing here, such as a key
  const past = i => (close.get(i) ?? i) + 1; // after a word, or after the whole bracket
  // The names of a list such as a, { b, c: [d] }, ...e = value
  const declare = (i, end, into = declared) => {
    while (i < end) {
      if (["...", ":"].includes(all[i])) { i++; continue; }
      if (all[i + 1] === ":") { names.add(i); i += 2; continue; }
      if (close.has(i)) declare(i + 1, close.get(i), into);
      else if (isWord(all[i])) { declared.add(all[i]); into.add(all[i]); }
      while (i < end && all[i] !== ",") i = past(i);
      i++;
    }
  };
  for (let i = 0; i < all.length; i++) {
    const token = all[i], exported = all[i - 1] === "export" || all[i - 2] === "export"; // export default, export async
    if (["import", "export"].includes(token) && all[i + 1] === "{") {
      const end = close.get(i + 1), from = all[end + 1] === "from" ? all[end + 2].slice(1, -1) : null;
      for (const part of all.slice(i + 2, end).join(" ").split(",").filter(part => part.trim())) {
        const [name, as = name] = part.trim().split(" as ");
        if (token === "export") file.exports.add(as);
        if (from) file.imports.push({ name, from, as: token === "import" && as }); else file.used.add(name);
        if (token === "import") declared.add(as);
      }
      i = end;
    } else if (token === "import" && isWord(all[i + 1])) declared.add(all[i + 1]); // the default of a file
    else if (["const", "let", "var"].includes(token)) {
      let end = past(i + 1), value = false; // past the first name, which can be "of"
      while (end < all.length && !/^[;)\]}]$/.test(all[end]) && (value || !["of", "in"].includes(all[end]))) { value ||= all[end] === "="; end = past(end); }
      declare(i + 1, end, exported ? file.exports : declared);
    } else if (["function", "class"].includes(token) && isWord(all[i + 1])) {
      declared.add(all[i + 1]);
      if (exported) file.exports.add(all[i + 1]);
    } else if (token === "=>") {
      if (all[i - 1] === ")") declare(start.get(i - 1) + 1, i - 1); else declared.add(all[i - 1]);
    } else if (token === "(" && all[past(i)] === "{" && !["if", "for", "while", "switch"].includes(all[i - 1])) { // a function, a method, a catch
      declare(i + 1, close.get(i));
      names.add(i - 1);
    }
  }
  let importing = false;
  all.forEach((token, i) => {
    if (["import", "export"].includes(token) && all[i + 1] === "{") importing = true;
    if (importing) { if (token === "}") importing = false; return; }
    if (isWord(token) && !names.has(i) && ![".", "?."].includes(all[i - 1]) && !(all[i + 1] === ":" && ["{", ","].includes(all[i - 1]))) file.used.add(token);
  });
  return { ...file, declared };
}

// The faults of a mod, given as { "name.js": code }.
function faults(sources) {
  const files = new Map(Object.entries(sources).map(([name, code]) => [name, read(code)])), missing = [], unused = [];
  for (const [name, file] of files) {
    for (const item of file.imports) {
      const from = item.from.startsWith("./") && files.get(item.from.slice(2));
      if (from && !from.exports.has(item.name)) missing.push(`${name}: ${item.from.slice(2)} does not export ${item.name}`);
      if (item.as && !file.used.has(item.as)) unused.push(`${name}: ${item.as}`);
    }
    for (const word of file.used) if (![file.declared, LANGUAGE, GLOBALS].some(known => known.has(word))) missing.push(`${name}: ${word} is neither imported nor declared`);
  }
  return { missing, unused };
}

test("the reader tells a use from a comment, a string, a property and a name declared here", () => {
  const lib = "export const A = 1, B = [2, 3];\nexport { C as D } from './x.js';";
  const found = code => faults({ "lib.js": lib, "a.js": "let f, a, b, x, y, z;" + code }).missing;
  for (const use of ["A;", "f(...A());", "`${x ? `${A}` : 1}`;", "({ A });", "x ? y : A;", "x ? A : y;", "({ [A]: 1 });", "a / A / b;", "class X extends A {}", "let of = A;", "f({ a: A });", "D;"])
    assert.equal(found(use).length, 1, use);
  for (const fine of ["// A", "/* A() */", "'A';", '"\\"A";', "`A \\${A}`;", "/[/]A/.test(x);", "x.A; x?.A; ({ A: 1 });", "class X { A() {} }", "const { x: [A = 2] } = y;",
    "for (const [A] of y) A;", "const x = f(1, 2), A = 3;", "(x, { A }) => A;", "A => A;", "let of = 1, A = 2;", "import { D as A } from './lib.js'; A;", "try {} catch (A) { A; }", "import { A } from './lib.js'; A;", "import { B as A } from './lib.js'; A;"])
    assert.deepEqual(found(fine), [], fine);
  assert.deepEqual(found("import { gone } from './lib.js'; gone;"), ["a.js: lib.js does not export gone"]);
});

test("each file of the mod imports the names it uses, from a file that exports them, and no other", () => {
  const mod = new URL("../mods/director/", import.meta.url);
  const sources = Object.fromEntries(readdirSync(mod).filter(name => name.endsWith(".js")).map(name => [name, readFileSync(new URL(name, mod), "utf8")]));
  // The dialogs of the sandbox run beside a copy of the mod.
  sources["sandbox.js"] = readFileSync(new URL("../scripts/ui-sandbox-lib/uitest/main.js", import.meta.url), "utf8");
  const { missing, unused } = faults(sources);
  assert.deepEqual(missing, []);
  assert.deepEqual(unused, []);
});

// Files that import each other run in an order that depends on the first one asked for: a constant read at the top of
// one may not exist yet, and nothing opens. Herdr asks for main.js. Herdr's own modules are stand-ins that answer anything.
// These three cannot come first: dialogs.js reads a constant of common.js, which imports it through tickets.js.
const NEVER_FIRST = ["common.js", "decisions.js", "notes.js"];
test("each file of the mod loads, whichever comes first", async () => {
  const mod = new URL("../mods/director/", import.meta.url), names = readdirSync(mod).filter(name => name.endsWith(".js"));
  const asked = new Map();
  for (const name of names) for (const { from, name: item } of read(readFileSync(new URL(name, mod), "utf8")).imports)
    if (!from.startsWith("./")) asked.set(from, (asked.get(from) ?? new Set()).add(item));
  const standIn = items => "data:text/javascript," + encodeURIComponent("const any = new Proxy(function () {}, { get: (own, key) => key === 'prototype' ? own.prototype : any, apply: () => any });\n"
    + [...items].map(item => `export const ${item} = any;`).join("\n"));
  const { localStorage } = globalThis;
  Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => null, setItem() {} }, configurable: true, writable: true });
  // The mark after ? follows the imports of a file, so each first file gets its own copy of all the others.
  const hooks = registerHooks({ resolve(spec, context, next) {
    if (/^(herdr|gpui-)/.test(spec)) return { url: standIn(asked.get(spec) ?? []), shortCircuit: true };
    const found = next(spec, context), mark = context.parentURL?.match(/\?first=.*/)?.[0];
    return mark && spec.startsWith("./") ? { ...found, url: found.url + mark } : found;
  } });
  const faults = [];
  try {
    for (const name of names.filter(name => !NEVER_FIRST.includes(name))) await import(new URL(`${name}?first=${name}`, mod)).catch(error => faults.push(`${name} first: ${error.stack.split("\n").slice(0, 2).join(" ")}`));
  } finally {
    hooks.deregister();
    Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true, writable: true });
  }
  assert.deepEqual(faults, []);
});
