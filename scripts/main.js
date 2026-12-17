/**
 * Character Sheet Exporter for Foundry VTT (v12–v13).
 *
 * Adds an "Export Sheet" button to actor sheet headers and the Actors sidebar
 * context menu. Exports to Markdown, standalone HTML, a print view (save as PDF),
 * or JSON. Has dedicated extractors for dnd5e and pf2e, and a generic fallback
 * that works with any system.
 */

const MODULE_ID = "sheet-exporter";
const FORMATS = ["markdown", "html", "print", "json"];

/* -------------------------------------------- */
/*  Small helpers                               */
/* -------------------------------------------- */

const t = (key, data) => (data ? game.i18n.format(`SHEETEXPORT.${key}`, data) : game.i18n.localize(`SHEETEXPORT.${key}`));
const loc = (s) => (typeof s === "string" ? game.i18n.localize(s) : s);
const get = (obj, path) => foundry.utils.getProperty(obj, path);
const signed = (n) => (typeof n === "number" ? (n >= 0 ? `+${n}` : `${n}`) : n ?? "—");
const isBlank = (v) => v === undefined || v === null || v === "";

function saveFile(data, type, filename) {
  const fn = foundry.utils.saveDataToFile ?? globalThis.saveDataToFile;
  fn(data, type, filename);
}

function slug(name) {
  return (name || "character").replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "character";
}

function escapeHTML(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Replace Foundry enricher syntax with plain labels so exports read cleanly outside Foundry. */
function stripEnrichers(html) {
  return String(html ?? "")
    .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1") // @UUID[...]{Label} -> Label
    .replace(/@\w+\[([^\]]*)\]/g, (_, inner) => inner.split(".").pop()) // @Check[...] -> last segment
    .replace(/\[\[\/?\w*\s*([^\]]*)\]\](?:\{([^}]*)\})?/g, (_, roll, label) => label || roll) // [[/r 1d6]] -> 1d6
    .trim();
}

/** Very small sanitizer for exported HTML: drop scripts, event handlers and javascript: URLs. */
function sanitizeHTML(html) {
  const div = document.createElement("div");
  div.innerHTML = stripEnrichers(html);
  div.querySelectorAll("script, style, iframe, object, embed").forEach((el) => el.remove());
  div.querySelectorAll("*").forEach((el) => {
    for (const attr of [...el.attributes]) {
      if (attr.name.startsWith("on") || /^\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
    }
  });
  return div.innerHTML;
}

/** Convert HTML to readable plain text / light Markdown. */
function htmlToText(html) {
  const div = document.createElement("div");
  div.innerHTML = stripEnrichers(html);
  div.querySelectorAll("br").forEach((el) => el.replaceWith("\n"));
  div.querySelectorAll("li").forEach((el) => el.prepend("- "));
  div.querySelectorAll("strong, b").forEach((el) => el.replaceWith(`**${el.textContent}**`));
  div.querySelectorAll("em, i").forEach((el) => el.replaceWith(`*${el.textContent}*`));
  div.querySelectorAll("p, div, li, h1, h2, h3, h4, h5, h6, tr").forEach((el) => el.append("\n"));
  return div.textContent.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function absoluteURL(path) {
  if (!path) return "";
  try { return new URL(path, window.location.href).href; } catch { return path; }
}

function itemTypeLabel(type) {
  const key = CONFIG.Item?.typeLabels?.[type] ?? `TYPES.Item.${type}`;
  const label = game.i18n.localize(key);
  return label === key ? type.charAt(0).toUpperCase() + type.slice(1) : label;
}

/* -------------------------------------------- */
/*  Normalized sheet model                      */
/* -------------------------------------------- */

/**
 * @typedef {object} SheetData
 * @property {string} name
 * @property {string} img
 * @property {string} system          Game system title
 * @property {{label:string,value:any}[]} summary   Headline facts (level, class, HP, AC…)
 * @property {{label:string,score:any,mod:any}[]} abilities
 * @property {{title:string,rows:{label:string,value:any}[]}[]} sections
 * @property {{title:string,items:{name:string,detail:string,description:string}[]}[]} items
 * @property {string} biography      HTML
 */

function buildItems(actor, detailFn) {
  const groups = new Map();
  const sorted = [...actor.items].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name));
  for (const item of sorted) {
    const title = itemTypeLabel(item.type);
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push({
      name: item.name,
      detail: detailFn?.(item) ?? genericItemDetail(item),
      description: get(item, "system.description.value") ?? (typeof item.system?.description === "string" ? item.system.description : "") ?? ""
    });
  }
  return [...groups].map(([title, items]) => ({ title, items }));
}

function genericItemDetail(item) {
  const parts = [];
  const qty = get(item, "system.quantity");
  if (typeof qty === "number" && qty !== 1) parts.push(`×${qty}`);
  const qtyValue = get(item, "system.quantity.value");
  if (typeof qtyValue === "number" && qtyValue !== 1) parts.push(`×${qtyValue}`);
  if (get(item, "system.equipped") === true) parts.push("equipped");
  return parts.join(", ");
}

/* ---------- D&D 5e ---------- */

function extractDnd5e(actor) {
  const s = actor.system;
  const C = CONFIG.DND5E ?? {};
  const summary = [];

  const classes = Object.values(actor.classes ?? {}).map((c) => {
    const sub = c.subclass?.name ? ` (${c.subclass.name})` : "";
    return `${c.name}${sub} ${c.system.levels}`;
  });
  if (classes.length) summary.push({ label: "Class", value: classes.join(" / ") });
  if (!isBlank(get(s, "details.level"))) summary.push({ label: "Level", value: s.details.level });
  if (!isBlank(get(s, "details.cr"))) summary.push({ label: "CR", value: s.details.cr });
  const race = get(s, "details.race");
  const raceName = typeof race === "string" ? race : race?.name ?? actor.items.find((i) => i.type === "race")?.name;
  if (raceName) summary.push({ label: "Species", value: raceName });
  const bg = actor.items.find((i) => i.type === "background")?.name ?? (typeof s.details?.background === "string" ? s.details.background : null);
  if (bg) summary.push({ label: "Background", value: bg });
  if (s.details?.alignment) summary.push({ label: "Alignment", value: s.details.alignment });

  const hp = s.attributes?.hp ?? {};
  summary.push({ label: "HP", value: `${hp.value ?? "—"} / ${hp.max ?? "—"}${hp.temp ? ` (+${hp.temp} temp)` : ""}` });
  summary.push({ label: "AC", value: get(s, "attributes.ac.value") ?? "—" });
  if (!isBlank(get(s, "attributes.prof"))) summary.push({ label: "Proficiency", value: signed(s.attributes.prof) });
  const init = get(s, "attributes.init.total") ?? get(s, "attributes.init.mod");
  if (!isBlank(init)) summary.push({ label: "Initiative", value: signed(init) });
  const mv = s.attributes?.movement ?? {};
  const speeds = ["walk", "fly", "swim", "climb", "burrow"].filter((k) => mv[k]).map((k) => `${k} ${mv[k]} ${mv.units ?? "ft"}`);
  if (speeds.length) summary.push({ label: "Speed", value: speeds.join(", ") });
  const dc = get(s, "attributes.spell.dc") ?? get(s, "attributes.spelldc");
  if (!isBlank(dc) && actor.items.some((i) => i.type === "spell")) summary.push({ label: "Spell Save DC", value: dc });

  const abilities = Object.entries(s.abilities ?? {}).map(([key, a]) => ({
    label: loc(C.abilities?.[key]?.label ?? key.toUpperCase()),
    score: a.value,
    mod: signed(a.mod),
    save: signed(a.save?.value ?? a.save)
  }));

  const skills = Object.entries(s.skills ?? {}).map(([key, sk]) => {
    const prof = sk.value >= 2 ? " ◆" : sk.value >= 1 ? " ●" : sk.value > 0 ? " ◐" : "";
    return { label: `${loc(C.skills?.[key]?.label ?? key)}${prof}`, value: signed(sk.total ?? sk.mod) };
  }).sort((a, b) => a.label.localeCompare(b.label));

  const sections = [];
  if (abilities.length && abilities[0].save !== undefined) {
    sections.push({ title: "Saving Throws", rows: abilities.map((a) => ({ label: a.label, value: a.save })) });
  }
  if (skills.length) sections.push({ title: "Skills", rows: skills });
  const senses = Object.entries(s.attributes?.senses ?? {}).filter(([k, v]) => typeof v === "number" && v > 0).map(([k, v]) => ({ label: k, value: `${v} ${s.attributes.senses.units ?? "ft"}` }));
  if (senses.length) sections.push({ title: "Senses", rows: senses });

  const currency = Object.entries(s.currency ?? {}).filter(([, v]) => v).map(([k, v]) => ({ label: k.toUpperCase(), value: v }));
  if (currency.length) sections.push({ title: "Currency", rows: currency });

  const items = buildItems(actor, (item) => {
    const parts = [];
    const sys = item.system;
    if (item.type === "class") parts.push(`level ${sys.levels}`);
    if (item.type === "spell") {
      parts.push(sys.level === 0 ? "cantrip" : `level ${sys.level}`);
      if (sys.preparation?.mode === "prepared" && sys.preparation?.prepared) parts.push("prepared");
      if (sys.prepared === 1) parts.push("prepared");
    }
    if (typeof sys.quantity === "number" && sys.quantity !== 1) parts.push(`×${sys.quantity}`);
    if (sys.equipped) parts.push("equipped");
    if (sys.attunement && sys.attuned) parts.push("attuned");
    const uses = sys.uses;
    if (uses?.max) parts.push(`${uses.value ?? (uses.max - (uses.spent ?? 0))}/${uses.max} uses`);
    return parts.join(", ");
  });

  return { summary, abilities, sections, items, biography: get(s, "details.biography.value") ?? "" };
}

/* ---------- Pathfinder 2e ---------- */

function extractPf2e(actor) {
  const s = actor.system;
  const summary = [];
  if (actor.ancestry?.name) summary.push({ label: "Ancestry", value: actor.heritage?.name ? `${actor.ancestry.name} (${actor.heritage.name})` : actor.ancestry.name });
  if (actor.class?.name) summary.push({ label: "Class", value: actor.class.name });
  if (actor.background?.name) summary.push({ label: "Background", value: actor.background.name });
  if (!isBlank(actor.level)) summary.push({ label: "Level", value: actor.level });
  const hp = s.attributes?.hp ?? {};
  summary.push({ label: "HP", value: `${hp.value ?? "—"} / ${hp.max ?? "—"}${hp.temp ? ` (+${hp.temp} temp)` : ""}` });
  summary.push({ label: "AC", value: get(s, "attributes.ac.value") ?? actor.armorClass?.value ?? "—" });
  const perception = actor.perception?.mod ?? get(s, "perception.mod") ?? get(s, "attributes.perception.value");
  if (!isBlank(perception)) summary.push({ label: "Perception", value: signed(perception) });
  const speed = get(s, "attributes.speed.total") ?? get(s, "attributes.speed.value");
  if (!isBlank(speed)) summary.push({ label: "Speed", value: `${speed} ft` });

  const abilities = Object.entries(s.abilities ?? {}).map(([key, a]) => ({
    label: loc(CONFIG.PF2E?.abilities?.[key] ?? key.toUpperCase()),
    score: a.value ?? "",
    mod: signed(a.mod)
  }));

  const sections = [];
  const saves = Object.entries(actor.saves ?? {}).map(([k, sv]) => ({ label: sv.label ?? k, value: signed(sv.mod) }));
  if (saves.length) sections.push({ title: "Saving Throws", rows: saves });
  const skills = Object.values(actor.skills ?? {}).map((sk) => ({ label: sk.label, value: signed(sk.mod) })).sort((a, b) => a.label.localeCompare(b.label));
  if (skills.length) sections.push({ title: "Skills", rows: skills });

  const items = buildItems(actor, (item) => {
    const parts = [];
    const sys = item.system;
    if (item.type === "spell") parts.push(item.isCantrip ? "cantrip" : `rank ${sys.level?.value ?? ""}`);
    if (item.type === "feat" && sys.level?.value) parts.push(`level ${sys.level.value}`);
    if (typeof sys.quantity === "number" && sys.quantity !== 1) parts.push(`×${sys.quantity}`);
    if (sys.equipped?.carryType === "worn" || sys.equipped?.handsHeld > 0) parts.push("equipped");
    return parts.join(", ");
  });

  return { summary, abilities, sections, items, biography: get(s, "details.biography.backstory") ?? get(s, "details.publicNotes") ?? "" };
}

/* ---------- Generic (any system) ---------- */

/** Walk system data and collect readable leaf values, grouped by top-level key. */
function extractGeneric(actor) {
  const sections = [];
  const system = actor.system?.toObject?.() ?? foundry.utils.deepClone(actor.system ?? {});
  let biography = "";

  const walk = (obj, prefix, rows, depth) => {
    if (depth > 4 || !obj || typeof obj !== "object") return;
    for (const [k, v] of Object.entries(obj)) {
      const label = prefix ? `${prefix} › ${k}` : k;
      if (v === null || v === undefined || v === "") continue;
      if (typeof v === "string") {
        if (/<\/?[a-z][\s\S]*>/i.test(v) && v.length > 40) {
          if (!biography && /bio|description|notes|backstory/i.test(label)) biography = v;
          continue;
        }
        if (v.length <= 120) rows.push({ label, value: v });
      } else if (typeof v === "number" || typeof v === "boolean") {
        rows.push({ label, value: String(v) });
      } else if (Array.isArray(v)) {
        if (v.length && v.every((x) => typeof x !== "object")) rows.push({ label, value: v.join(", ") });
      } else {
        walk(v, label, rows, depth + 1);
      }
    }
  };

  for (const [key, value] of Object.entries(system)) {
    const rows = [];
    if (value && typeof value === "object" && !Array.isArray(value)) walk(value, "", rows, 0);
    else walk({ [key]: value }, "", rows, 0);
    if (rows.length) sections.push({ title: key.charAt(0).toUpperCase() + key.slice(1), rows: rows.slice(0, 200) });
  }

  return { summary: [], abilities: [], sections, items: buildItems(actor), biography };
}

const EXTRACTORS = { dnd5e: extractDnd5e, pf2e: extractPf2e };

/** Build a normalized, system-independent model of an actor's sheet. */
export function buildSheetData(actor) {
  const extractor = EXTRACTORS[game.system.id] ?? extractGeneric;
  let data;
  try {
    data = extractor(actor);
  } catch (err) {
    console.warn(`${MODULE_ID} | ${game.system.id} extractor failed, falling back to generic`, err);
    data = extractGeneric(actor);
  }
  return {
    name: actor.name,
    img: actor.img,
    type: actor.type,
    system: game.system.title,
    exported: new Date().toLocaleString(),
    ...data
  };
}

/* -------------------------------------------- */
/*  Renderers                                   */
/* -------------------------------------------- */

export function toMarkdown(d, { descriptions = true } = {}) {
  const out = [`# ${d.name}`, "", `*${d.system} · ${d.type} · exported ${d.exported}*`, ""];

  if (d.summary.length) {
    for (const r of d.summary) out.push(`- **${r.label}:** ${r.value}`);
    out.push("");
  }
  if (d.abilities.length) {
    out.push("## Abilities", "");
    out.push(`| ${d.abilities.map((a) => a.label).join(" | ")} |`);
    out.push(`|${d.abilities.map(() => ":-:").join("|")}|`);
    out.push(`| ${d.abilities.map((a) => (isBlank(a.score) ? a.mod : `${a.score} (${a.mod})`)).join(" | ")} |`, "");
  }
  for (const sec of d.sections) {
    out.push(`## ${sec.title}`, "", "| | |", "|---|---|");
    for (const r of sec.rows) out.push(`| ${String(r.label).replace(/\|/g, "\\|")} | ${String(r.value).replace(/\|/g, "\\|")} |`);
    out.push("");
  }
  for (const group of d.items) {
    out.push(`## ${group.title}`, "");
    for (const it of group.items) {
      out.push(`- **${it.name}**${it.detail ? ` — ${it.detail}` : ""}`);
      if (descriptions && it.description) {
        const text = htmlToText(it.description);
        if (text) out.push(text.split("\n").map((l) => `  > ${l}`).join("\n"));
      }
    }
    out.push("");
  }
  if (d.biography) {
    const bio = htmlToText(d.biography);
    if (bio) out.push("## Biography", "", bio, "");
  }
  return out.join("\n");
}

export function toHTML(d, { descriptions = true, autoPrint = false } = {}) {
  const e = escapeHTML;
  const summary = d.summary.map((r) => `<div class="stat"><span>${e(r.label)}</span><strong>${e(r.value)}</strong></div>`).join("");
  const abilities = d.abilities.map((a) => `<div class="ability"><span>${e(a.label)}</span><strong>${e(isBlank(a.score) ? a.mod : a.score)}</strong>${isBlank(a.score) ? "" : `<em>${e(a.mod)}</em>`}</div>`).join("");
  const sections = d.sections.map((sec) => `<section class="table"><h2>${e(sec.title)}</h2><table>${sec.rows.map((r) => `<tr><td>${e(r.label)}</td><td>${e(r.value)}</td></tr>`).join("")}</table></section>`).join("");
  const items = d.items.map((g) => `<section class="items"><h2>${e(g.title)}</h2><ul>${g.items.map((it) => `<li><strong>${e(it.name)}</strong>${it.detail ? ` <span class="detail">${e(it.detail)}</span>` : ""}${descriptions && it.description ? `<div class="desc">${sanitizeHTML(it.description)}</div>` : ""}</li>`).join("")}</ul></section>`).join("");
  const bio = d.biography ? `<section class="bio"><h2>Biography</h2>${sanitizeHTML(d.biography)}</section>` : "";
  const img = d.img && !d.img.includes("mystery-man") ? `<img class="portrait" src="${e(absoluteURL(d.img))}" alt="">` : "";

  return `<!DOCTYPE html>
<html lang="${e(game.i18n.lang)}">
<head>
<meta charset="utf-8">
<title>${e(d.name)}</title>
<style>
  :root { --ink:#1d1a17; --muted:#6b635b; --rule:#d8d0c4; --accent:#7a2e1f; --paper:#fdfbf7; }
  * { box-sizing: border-box; }
  body { font: 14px/1.45 Georgia, "Times New Roman", serif; color: var(--ink); background: var(--paper); margin: 0; padding: 2rem; }
  main { max-width: 900px; margin: 0 auto; }
  header { display: flex; gap: 1.25rem; align-items: center; border-bottom: 2px solid var(--accent); padding-bottom: 1rem; margin-bottom: 1rem; }
  .portrait { width: 110px; height: 110px; object-fit: cover; border-radius: 6px; border: 1px solid var(--rule); }
  h1 { margin: 0; font-size: 2rem; color: var(--accent); }
  .meta { color: var(--muted); font-style: italic; }
  h2 { font-size: 1.05rem; text-transform: uppercase; letter-spacing: .06em; color: var(--accent); border-bottom: 1px solid var(--rule); margin: 1.25rem 0 .5rem; padding-bottom: .2rem; }
  .stats { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: .5rem; }
  .stat { border: 1px solid var(--rule); border-radius: 4px; padding: .35rem .6rem; background: #fff; }
  .stat span { display: block; font-size: .75rem; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  .abilities { display: grid; grid-template-columns: repeat(auto-fit, minmax(90px, 1fr)); gap: .5rem; margin-top: .5rem; }
  .ability { text-align: center; border: 1px solid var(--rule); border-radius: 6px; padding: .5rem; background: #fff; }
  .ability span { display: block; font-size: .72rem; text-transform: uppercase; color: var(--muted); }
  .ability strong { display: block; font-size: 1.5rem; }
  .ability em { font-style: normal; color: var(--muted); }
  .grid { columns: 2 280px; column-gap: 1.5rem; }
  .grid section { break-inside: avoid; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: .15rem .3rem; border-bottom: 1px dotted var(--rule); vertical-align: top; }
  td:last-child { text-align: right; white-space: nowrap; }
  ul { padding-left: 1.1rem; margin: 0; }
  li { margin: .3rem 0; }
  .detail { color: var(--muted); font-style: italic; }
  .desc { font-size: .9em; color: #3a342e; margin: .2rem 0 .5rem; }
  .desc p { margin: .25rem 0; }
  footer { margin-top: 2rem; color: var(--muted); font-size: .8rem; text-align: center; }
  @media print {
    body { background: #fff; padding: 0; font-size: 11.5px; }
    h2 { break-after: avoid; }
    li, .stat, .ability { break-inside: avoid; }
  }
</style>
</head>
<body>
<main>
  <header>${img}<div><h1>${e(d.name)}</h1><div class="meta">${e(d.system)} · ${e(d.type)}</div></div></header>
  ${summary ? `<div class="stats">${summary}</div>` : ""}
  ${abilities ? `<div class="abilities">${abilities}</div>` : ""}
  ${sections ? `<div class="grid">${sections}</div>` : ""}
  ${items}
  ${bio}
  <footer>Exported from Foundry VTT · ${e(d.exported)}</footer>
</main>
${autoPrint ? `<script>window.addEventListener("load", () => setTimeout(() => window.print(), 300));<\/script>` : ""}
</body>
</html>`;
}

/* -------------------------------------------- */
/*  Public export API                           */
/* -------------------------------------------- */

/**
 * Export an actor.
 * @param {Actor} actor
 * @param {"markdown"|"html"|"print"|"json"} format
 * @param {{descriptions?: boolean}} [options]
 */
export async function exportActor(actor, format = "markdown", { descriptions = true } = {}) {
  const name = slug(actor.name);
  switch (format) {
    case "json": {
      const payload = { sheet: buildSheetData(actor), document: actor.toObject() };
      saveFile(JSON.stringify(payload, null, 2), "application/json", `${name}.json`);
      break;
    }
    case "html":
      saveFile(toHTML(buildSheetData(actor), { descriptions }), "text/html", `${name}.html`);
      break;
    case "print": {
      const win = window.open("", "_blank");
      if (!win) return ui.notifications.warn(t("PopupBlocked"));
      win.document.open();
      win.document.write(toHTML(buildSheetData(actor), { descriptions, autoPrint: true }));
      win.document.close();
      return;
    }
    default:
      saveFile(toMarkdown(buildSheetData(actor), { descriptions }), "text/markdown", `${name}.md`);
  }
  ui.notifications.info(t("Exported", { name: actor.name, format: format.toUpperCase() }));
}

/** Export every character the user can see into a single Markdown file. */
export async function exportAll({ type = "character", descriptions = false } = {}) {
  const actors = game.actors.filter((a) => (!type || a.type === type) && a.testUserPermission(game.user, "OBSERVER"));
  const md = actors.map((a) => toMarkdown(buildSheetData(a), { descriptions })).join("\n\n---\n\n");
  saveFile(md, "text/markdown", `${slug(game.world.title)}_characters.md`);
  ui.notifications.info(t("Exported", { name: `${actors.length} actors`, format: "MARKDOWN" }));
}

/** Show the format-picker dialog, then export. */
export async function promptExport(actor) {
  const fallback = game.settings.get(MODULE_ID, "defaultFormat");
  const labels = { markdown: t("Markdown"), html: t("HTML"), print: t("Print"), json: t("JSON") };
  const content = `
    <div class="sheet-exporter-dialog">
      <p>${t("Prompt", { name: escapeHTML(actor.name) })}</p>
      ${FORMATS.map((f) => `<label class="radio"><input type="radio" name="format" value="${f}" ${f === fallback ? "checked" : ""}> ${labels[f]}</label>`).join("")}
      <hr>
      <label class="radio"><input type="checkbox" name="descriptions" checked> ${t("IncludeDescriptions")}</label>
    </div>`;

  const DialogV2 = foundry.applications?.api?.DialogV2;
  let choice;
  if (DialogV2) {
    choice = await DialogV2.wait({
      window: { title: t("Title"), icon: "fa-solid fa-file-export" },
      content,
      rejectClose: false,
      buttons: [{
        action: "export",
        label: t("Button"),
        icon: "fa-solid fa-file-export",
        default: true,
        callback: (event, button) => {
          const form = button.form;
          return { format: form.querySelector("[name=format]:checked")?.value ?? fallback, descriptions: form.querySelector("[name=descriptions]").checked };
        }
      }]
    });
  } else {
    choice = await Dialog.prompt({
      title: t("Title"),
      content: `<form>${content}</form>`,
      label: t("Button"),
      rejectClose: false,
      callback: (html) => {
        const root = html[0] ?? html;
        return { format: root.querySelector("[name=format]:checked")?.value ?? fallback, descriptions: root.querySelector("[name=descriptions]").checked };
      }
    });
  }
  if (!choice || choice === "export") return;
  return exportActor(actor, choice.format, { descriptions: choice.descriptions });
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "defaultFormat", {
    name: "SHEETEXPORT.SettingDefaultFormat",
    hint: "SHEETEXPORT.SettingDefaultFormatHint",
    scope: "client",
    config: true,
    type: String,
    choices: { markdown: "SHEETEXPORT.Markdown", html: "SHEETEXPORT.HTML", print: "SHEETEXPORT.Print", json: "SHEETEXPORT.JSON" },
    default: "markdown"
  });

  // Expose an API for macros: game.modules.get("sheet-exporter").api.exportActor(actor, "html")
  game.modules.get(MODULE_ID).api = { exportActor, exportAll, promptExport, buildSheetData, toMarkdown, toHTML };
});

// Header button on Application v1 actor sheets (most v12 systems, pf2e).
Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
  if (!sheet.actor?.testUserPermission(game.user, "OBSERVER")) return;
  buttons.unshift({
    label: t("Button"),
    class: "sheet-exporter",
    icon: "fa-solid fa-file-export",
    onclick: () => promptExport(sheet.actor)
  });
});

// Header control on ApplicationV2 actor sheets (v13 core + dnd5e 4/5 sheets).
Hooks.on("getHeaderControlsActorSheetV2", (sheet, controls) => {
  const actor = sheet.actor ?? sheet.document;
  if (!actor?.testUserPermission(game.user, "OBSERVER")) return;
  if (controls.some((c) => c.action === "sheetExporter")) return;
  // Register as an action too, for cores whose header controls dispatch by action only.
  if (sheet.options?.actions) sheet.options.actions.sheetExporter = () => promptExport(actor);
  controls.push({
    action: "sheetExporter",
    icon: "fa-solid fa-file-export",
    label: "SHEETEXPORT.Button",
    onClick: () => promptExport(actor)
  });
});

// Right-click menu in the Actors sidebar.
function addContextOption(options) {
  const actorFrom = (li) => {
    const el = li instanceof HTMLElement ? li : li?.[0];
    const id = el?.dataset.entryId ?? el?.dataset.documentId;
    return game.actors.get(id);
  };
  const canExport = (li) => actorFrom(li)?.testUserPermission(game.user, "OBSERVER") ?? false;
  options.push({
    // Foundry v14 entry format
    label: "SHEETEXPORT.Button",
    icon: '<i class="fa-solid fa-file-export"></i>',
    visible: canExport,
    onClick: (_event, li) => promptExport(actorFrom(li)),
    // Foundry v12/v13 entry format
    name: "SHEETEXPORT.Button",
    condition: canExport,
    callback: (li) => promptExport(actorFrom(li))
  });
}
Hooks.on("getActorContextOptions", (_app, options) => addContextOption(options)); // v13+
Hooks.on("getActorDirectoryEntryContext", (_html, options) => addContextOption(options)); // v12
