// Cuts a Markdown file into what the Read view of the editor draws: text for Herdr's own renderer, code blocks and pictures
// (reader.js draws them). Herdr draws no picture that a text names, so each one is taken out of the text here.
// The text comes from an agent. No "![" is ever handed to the renderer: nothing can make it look for a picture, on the network
// or on this computer. A picture of the web becomes its alternative text and its address, as a link.
const LINE = 20000, TRIES = 500; // no picture is looked for in a longer line, or after this many "![": a hostile file must not hang the window
const JOINER = "\u2060"; // between "!" and "[" of a code: it does not show, and no renderer reads a picture there
const ITEM = /^([-*+]|\d{1,9}[.)])( +|$)/, RULE = /^([-*_])(?: *\1){2,} *$/, FENCE = /^(`{3,}|~{3,})(.*)$/;
const DEFINITION = /^ {0,3}\[(?!\^)((?:\\.|[^\\[\]])+)\]:\s*(?:<([^<>]*)>|(\S+))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*$/;

const plainly = words => words.replace(/\\([!-/:-@[-`{-~])/g, "$1");
const literally = words => words.replace(/[\\`*_[\]<>!|~#&]/g, "\\$&");
const named = label => plainly(label).trim().replace(/\s+/g, " ").toLowerCase();
const quiet = words => words.replaceAll("![", `!${JOINER}[`);
const opens = rest => { const m = FENCE.exec(rest); return m && !(m[1][0] === "`" && m[2].includes("`")) ? m : null; };
const closes = (rest, mark) => { const m = FENCE.exec(rest); return Boolean(m && m[1][0] === mark[0] && m[1].length >= mark.length && !m[2].trim()); };

// The address of a web page, as the browser will read it, or null. Everything else a link can hold is refused.
export function webLink(address) {
  if (!/^https?:\/\//i.test(address ?? "")) return null;
  try {
    const { protocol, hostname, href } = new URL(address);
    return /^https?:$/.test(protocol) && hostname ? { href, host: hostname } : null;
  } catch { return null; }
}

// "(path "title")", from its "(" on: { path, end }. Null when it is not one.
function target(line, at) {
  const space = i => { while (/\s/.test(line[i] ?? "")) i++; return i; };
  let i = space(at + 1), from = i, path;
  if (line[i] === "<") {
    from = ++i;
    while (i < line.length && line[i] !== ">") i += line[i] === "\\" ? 2 : 1;
    if (line[i] !== ">") return null;
    path = line.slice(from, i++);
  } else {
    let depth = 0;
    for (; i < line.length && !/\s/.test(line[i]); i++) {
      if (line[i] === "\\") i++;
      else if (line[i] === "(") depth++;
      else if (line[i] === ")" && !depth--) break;
    }
    path = line.slice(from, i);
  }
  i = space(i);
  const close = { '"': '"', "'": "'", "(": ")" }[line[i]];
  if (close) {
    for (i++; i < line.length && line[i] !== close; i++) if (line[i] === "\\") i++;
    i = space(i + 1);
  }
  return line[i] === ")" ? { path: plainly(path), end: i + 1 } : null;
}

// The picture that starts at "![": { alt, path, end }. Null when it is only text.
function pictureAt(line, at, known) {
  const last = Math.min(line.length, at + 1000);
  let i = at + 1, depth = 0;
  for (; i < last; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "[") depth++;
    else if (line[i] === "]" && !--depth) break;
  }
  if (i >= last) return null;
  const alt = line.slice(at + 2, i), found = line[i + 1] === "(" ? target(line.slice(0, i + 3000), i + 1) : null;
  if (found) return { alt: plainly(alt), ...found };
  const ref = /^\[([^\]]{0,1000})\]/.exec(line.slice(i + 1, i + 1003)), name = named(ref?.[1] || alt);
  return known.has(name) ? { alt: plainly(alt), path: known.get(name).path, end: i + 1 + (ref?.[0].length ?? 0) } : null;
}

// The text and the pictures of a line, in order. state.tries counts down for the whole file.
function scan(line, known, state) {
  if (!line.includes("![")) return [line];
  if (line.length > LINE) return [quiet(line)];
  const out = [], alone = new Set(); // lengths of a run of ` that nothing closes
  let words = "", i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === "\\") { words += line.slice(i, i += 2); continue; }
    if (c === "`") {
      const run = /^`+/.exec(line.slice(i))[0];
      let end = alone.has(run.length) ? -1 : i + run.length;
      while (end > 0) {
        end = line.indexOf(run, end);
        if (end < 0) break;
        const length = /^`+/.exec(line.slice(end))[0].length;
        end += length;
        if (length === run.length) break;
      }
      if (end < 0) alone.add(run.length);
      words += quiet(line.slice(i, end < 0 ? i + run.length : end));
      i = end < 0 ? i + run.length : end;
      continue;
    }
    if (c === "!" && line[i + 1] === "[") {
      const found = state.tries-- > 0 ? pictureAt(line, i, known) : null;
      if (found) {
        // [![alt](picture)](page): the page stays a link, and no other link goes inside it.
        const page = words.endsWith("[") && line[found.end] === "]" && line[found.end + 1] === "(" ? target(line, found.end + 1) : null;
        if (page) found.after = line.slice(found.end, page.end);
        out.push(words, found);
        words = "";
        i = page ? page.end : found.end;
      } else { words += "!\\["; i += 2; }
      continue;
    }
    words += c;
    i++;
  }
  return [...out, words];
}

/* { parts, pictures }. parts, in order: { kind: "text", text }, { kind: "code", text, lang } and { kind: "picture", at, label },
 * each with indent, the columns it is moved right by, as in a list. pictures: { path, alt }, the files to find, by at. label: how the text around names the picture. */
export function pageOf(source) {
  const lines = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n"), known = new Map(), parts = [], pictures = [], state = { tries: TRIES };
  for (const raw of lines) {
    const [, name, inside, bare] = raw.length < 3000 && DEFINITION.exec(raw) || [];
    if (name && !known.has(named(name))) known.set(named(name), { path: plainly(inside ?? bare), raw });
  }
  // base: the columns taken off the lines of this text. Null right after a cut: its first line says it.
  let buffer = [], base = 0, waiting = [], list = null, blank = true, fence = null, raw = null, quoted = false, number = 0, from = 0;
  const flush = () => {
    let text = quiet(buffer.join("\n"));
    if (buffer.some(line => line.trim() && !DEFINITION.test(line.slice(0, 3000)))) {
      const uses = new Set(known.size ? [...text.matchAll(/\[([^[\]]{1,200})\]/g)].map(m => named(m[1])) : []);
      const links = [...uses].filter(name => known.has(name)).map(name => quiet(known.get(name).raw));
      if (links.length) text += "\n\n" + links.join("\n"); // the definition of a link can be in another part
      parts.push({ kind: "text", text, indent: base ?? 0 });
    }
    buffer = [];
    base = null;
  };
  const add = (line, indent) => {
    if (!line.trim()) { if (base !== null) buffer.push(""); return; }
    if (base !== null && indent < base) flush();
    if (base === null) base = list === null ? 0 : indent;
    buffer.push(line.slice(base));
  };
  const show = (found, indent, label = null) => { parts.push({ kind: "picture", at: pictures.length, label, indent }); pictures.push({ path: found.path, alt: found.alt.trim() }); };
  // The pictures named in the lines above come under them.
  const settle = () => {
    if (!waiting.length) return;
    flush();
    for (const [found, label] of waiting) show(found, list ?? 0, label);
    waiting = [];
  };
  const code = (text, lang, indent) => { settle(); flush(); parts.push({ kind: "code", text, lang, indent }); };
  // What takes the place of a picture in the text.
  const said = found => {
    const link = webLink(found.path), alt = literally(found.alt.trim()), after = found.after ?? "";
    if (link) return `${alt || "Picture"}${after} (picture not loaded: <${link.href.replaceAll("|", "%7C")}>)`;
    if (/^([a-z][a-z\d+.-]*:|\/\/)/i.test(found.path)) return `${alt || "Picture"}${after} (picture not shown: only files of the project are)`;
    const label = `Picture ${++number}`;
    waiting.push([found, label]);
    return `${label}${alt ? ": " + alt : ""}${after}`;
  };

  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  if (end > 1) { code(lines.slice(1, end).join("\n"), "yaml", 0); from = end + 1; }
  for (let i = from; i < lines.length; i++) {
    const line = lines[i].replace(/^[ \t]+/, start => start.replaceAll("\t", "    ")), rest = line.trimStart(), indent = line.length - rest.length;
    if (fence) {
      if (closes(rest, fence.mark) && indent < fence.indent + 4) { code(fence.lines.join("\n"), fence.lang, fence.indent); fence = null; blank = true; }
      else fence.lines.push(lines[i].replace(/^[ \t]+/, start => { const wide = start.replaceAll("\t", "    "); return indent < fence.indent ? "" : fence.indent ? wide.slice(fence.indent) : start; }));
      continue;
    }
    const inner = quoted || rest[0] === ">" ? rest.replace(/^(?:> ?)+/, "") : rest;
    if (raw) { // a code block in a quote or beside the mark of a list: Herdr draws it with its text
      if (raw.quote && rest[0] !== ">") raw = null;
      else { add(line, indent); if (closes(inner, raw.mark)) raw = null; continue; }
    }
    if (!rest) { settle(); quoted = false; add("", 0); blank = true; continue; }
    if (quoted !== (rest[0] === ">")) { settle(); quoted = !quoted; }
    if (list !== null && blank && !indent && !ITEM.test(rest)) list = null;
    if (blank && indent >= (list ?? 0) + 4) {
      const some = [], shift = (list ?? 0) + 4;
      let last = i;
      for (let j = i; j < lines.length; j++) {
        const next = lines[j].replace(/^[ \t]+/, start => start.replaceAll("\t", "    "));
        if (next.trim() && !next.startsWith(" ".repeat(shift))) break;
        some.push(next.slice(shift));
        if (next.trim()) last = j;
      }
      code(some.slice(0, last - i + 1).join("\n"), "", list ?? 0);
      i = last;
      continue;
    }
    blank = false;
    const block = opens(rest);
    if (block) { settle(); fence = { mark: block[1], lang: block[2].trim().split(/\s/)[0], indent, lines: [] }; continue; }
    const item = !quoted && !RULE.test(rest) && ITEM.exec(rest), head = /^#{1,6}(\s|$)/.test(rest);
    if (item || head) settle();
    if (item) list = indent + item[1].length + Math.min(Math.max(item[2].length, 1), 4);
    const nested = quoted ? opens(inner) : item && opens(rest.slice(item[0].length));
    if (nested) { raw = { mark: nested[1], quote: quoted }; add(line, indent); continue; }
    const found = scan(line, known, state);
    // A line of its own: the pictures take its place.
    if (!item && !quoted && found.length > 1 && found.every(part => typeof part === "string" ? !part.trim() : !part.after && !/^([a-z][a-z\d+.-]*:|\/\/)/i.test(part.path))) {
      settle();
      flush();
      for (const part of found) if (typeof part !== "string") show(part, list === null ? 0 : indent);
      blank = true;
      continue;
    }
    add(found.map(part => typeof part === "string" ? part : said(part)).join(""), indent);
    if (head) settle();
  }
  if (fence) code(fence.lines.join("\n"), fence.lang, fence.indent);
  settle();
  flush();
  return { parts, pictures };
}
