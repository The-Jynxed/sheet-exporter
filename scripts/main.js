/**
 * Character Sheet Exporter for Foundry VTT (v12–v14).
 *
 * Adds an "Export Sheet" button to actor sheet headers and the Actors sidebar
 * context menu. Exports to Markdown, standalone HTML, a PDF file download, or
 * JSON. Nothing in this module opens a print dialog or calls window.print().
 * Has dedicated extractors for dnd5e, pf2e and pf1, and a generic fallback that
 * works with any system.
 */

const MODULE_ID = "sheet-exporter";
const FORMATS = ["markdown", "html", "pdf", "json"];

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

/* Names of linked documents, by link address. Filled by cacheLinkNames() before an export. */
const linkNames = new Map();

/** Turn the inside of a link (@UUID[...], or the older @Compendium[pack.id], @Item[id]) into a full address. */
function linkUuid(type, inner) {
  const target = inner.trim().split(/[#\s]/)[0]; // drop an anchor or options such as "inline=true"
  if (type === "UUID" || type === "Embed") return target;
  if (type === "Compendium") return `Compendium.${target}`;
  return CONST.WORLD_DOCUMENT_TYPES?.includes(type) ? `${type}.${target}` : null;
}

/** Name of a linked document. Undefined when there is no such link, null when its target is gone. */
function linkName(type, inner) {
  const uuid = linkUuid(type, inner);
  if (!uuid) return undefined;
  if (linkNames.has(uuid)) return linkNames.get(uuid);
  try { return fromUuidSync(uuid)?.name ?? null; } catch { return null; }
}

/** Look up the names of links that have no label of their own, so they don't come out as random ids. */
async function cacheLinkNames(actor) {
  const text = JSON.stringify(actor.toObject());
  const uuids = new Set();
  for (const [, type, inner] of text.matchAll(/@([A-Z]\w+)\[([^\]]+)\](?!\{)/g)) {
    const uuid = linkUuid(type, inner);
    if (uuid && !linkNames.get(uuid)) uuids.add(uuid);
  }
  await Promise.all([...uuids].map(async (uuid) => {
    let name = null;
    try { name = fromUuidSync(uuid)?.name ?? null; } catch { /* not in an index, load it below */ }
    if (!name) { try { name = (await fromUuid(uuid))?.name ?? null; } catch { name = null; } }
    linkNames.set(uuid, name);
  }));
}

/** Replace Foundry enricher syntax with plain labels so exports read cleanly outside Foundry. */
function stripEnrichers(html) {
  return String(html ?? "")
    .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1") // @UUID[...]{Label} -> Label
    .replace(/@(\w+)\[([^\]]*)\]/g, (_, type, inner) => { // @UUID[...] -> the linked document's name
      const name = linkName(type, inner);
      if (name) return escapeHTML(name);
      return name === null ? "(missing link)" : inner.split(".").pop(); // @Check[...] -> last segment
    })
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

/** Convert HTML to readable plain text (markdown: false) or light Markdown. */
function htmlToText(html, { markdown = true } = {}) {
  const div = document.createElement("div");
  div.innerHTML = stripEnrichers(html);
  div.querySelectorAll("script, style").forEach((el) => el.remove());
  div.querySelectorAll("br").forEach((el) => el.replaceWith("\n"));
  div.querySelectorAll("li").forEach((el) => el.prepend("- "));
  if (markdown) {
    div.querySelectorAll("strong, b").forEach((el) => el.replaceWith(`**${el.textContent}**`));
    div.querySelectorAll("em, i").forEach((el) => el.replaceWith(`*${el.textContent}*`));
  }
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

/* ---------- Pathfinder 1e ---------- */

/*
 * Pathfinder 1e works out nearly every total while the world is running and never saves
 * them, so everything here is read from the live actor and never from toObject().
 * Written against pf1 12.1. The `??` fallbacks cover where older versions kept a value.
 */

const pf1Total = (v) => (v && typeof v === "object" ? v.total ?? v.value : v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Read something that may not exist in another pf1 version without losing the whole sheet. */
function attempt(fn, fallback = undefined) {
  try { return fn() ?? fallback; } catch (err) {
    console.debug(`${MODULE_ID} | skipped a value`, err);
    return fallback;
  }
}

/** Work out a formula that has no dice in it. Returns null when it can't. */
function evalNumber(formula, rollData) {
  if (isNum(formula)) return formula;
  if (isBlank(formula)) return 0;
  try {
    const roll = new Roll(String(formula), rollData ?? {});
    if (!roll.isDeterministic) return null;
    const total = roll.evaluateSync({ strict: false }).total;
    return isNum(total) ? total : null;
  } catch { return null; }
}

/** Show inline maths such as [[floor(@item.level / 4)]] as its result. Rolls ([[/r 1d6]]) and dice are left alone. */
function resolveInlineMaths(html, rollData) {
  if (!html?.includes?.("[[")) return html ?? "";
  if (typeof rollData === "function") rollData = rollData(); // only built when needed: it is slow on big characters
  return String(html ?? "").replace(/\[\[(?!\/)((?:[^\[\]]|\[[^\[\]]*\])+)\]\](?:\{([^}]*)\})?/g, (match, formula, label) => {
    if (label) return label;
    const n = evalNumber(formula.trim(), rollData);
    return n === null ? match : String(Math.round(n * 100) / 100);
  });
}

function pf1Distance(feet) {
  const [value, unit] = attempt(() => pf1.utils.convertDistance(feet), null) ?? [feet, "ft"];
  return `${value} ${unit}`;
}
function pf1WeightUnit() {
  return attempt(() => pf1.utils.getWeightSystem() === "metric", false) ? "kg" : "lbs";
}
function pf1Weight(lbs) {
  const value = attempt(() => pf1.utils.convertWeight(lbs), lbs);
  return `${Math.round(value * 100) / 100} ${pf1WeightUnit()}`;
}

/**
 * Attack bonuses of one action, in order: [24, 24] for two claws, [12, 7] for a BAB +6 fighter.
 * getAttackSources() is what the sheet's own attack tooltip adds up: size, ability, proficiency,
 * enhancement, buffs, secondary-attack penalty and anything other modules add.
 */
function pf1AttackBonuses(actor, item, action, rollData = action?.getRollData()) {
  if (!action?.hasAttack) return [];
  const id = action.id ?? action._id;
  if (typeof item.getAttackSources !== "function" || typeof action.getAttacks !== "function") return attempt(() => item.getAttackArray(id), []);
  const base = item.getAttackSources(id).reduce((sum, src) => sum + (evalNumber(src.value, rollData) ?? 0), 0);
  return action.getAttacks({ full: true, resolve: true }).map((a) => base + (evalNumber(a.bonus, rollData) ?? 0));
}

function pf1DamageText(action, rollData = action?.getRollData()) {
  if (!action?.hasDamage) return "";
  const helper = globalThis.pf1?.utils?.handlebars?.helpers?.actionDamage ?? globalThis.Handlebars?.helpers?.actionDamage;
  const formula = helper ? attempt(() => String(helper(action, rollData, { hash: {} })), "") : "";
  if (!formula || formula === "undefined") return "";
  const ids = new Set((action.damage?.parts ?? []).flatMap((p) => [...(p.types ?? p.type?.values ?? [])]));
  const types = [...ids].map((id) => attempt(() => pf1.registry.damageTypes.get(id)?.name, null) ?? id);
  return `${formula}${types.length ? ` ${types.join("/").toLowerCase()}` : ""}${action.isHealing ? " (healing)" : ""}`;
}

function pf1RangeText(action, rollData = action.getRollData()) {
  const helper = globalThis.pf1?.utils?.handlebars?.helpers?.actionRange ?? globalThis.Handlebars?.helpers?.actionRange;
  const text = helper ? attempt(() => String(helper(action, rollData, { hash: {} }) ?? ""), "") : attempt(() => action.getLabels().range, "");
  return text === "undefined" || text === "null" ? "" : text;
}

/** One line for one action: "+12/+7 to hit, 1d8+6 slashing, crit 19-20/x2, 5 ft". */
function pf1ActionText(actor, item, action) {
  const parts = [];
  const rollData = action.getRollData();
  const bonuses = attempt(() => pf1AttackBonuses(actor, item, action, rollData), []);
  if (bonuses.length) parts.push(`${bonuses.map(signed).join("/")} to hit`);
  const damage = pf1DamageText(action, rollData);
  if (damage) parts.push(damage);
  if (bonuses.length && damage) {
    const range = action.critRange ?? 20;
    parts.push(`crit ${range < 20 ? `${range}-20` : "20"}/x${action.ability?.critMult ?? 2}`);
  }
  if (action.hasSave) {
    const dc = attempt(() => action.getDC(), null);
    if (isNum(dc)) parts.push(`DC ${dc}${action.save?.description ? ` ${action.save.description}` : ""}`);
  }
  const weapon = item.type === "attack" || item.type === "weapon";
  const range = weapon ? pf1RangeText(action, rollData) : attempt(() => action.getLabels().range, "");
  if (range) parts.push(range);
  return parts.join(", ");
}

function pf1Actions(item) {
  const actions = item.actions;
  if (!actions) return [];
  return actions.contents ?? [...(actions.values?.() ?? actions)];
}

function pf1Uses(item) {
  if (!attempt(() => item.isCharged, false)) return "";
  const { charges, maxCharges } = item;
  const per = item.system.uses?.per;
  if (!isNum(charges) || per === "single") return "";
  const period = { round: "/round", minute: "/minute", hour: "/hour", day: "/day", week: "/week", combat: "/combat" }[per] ?? "";
  return isNum(maxCharges) && maxCharges > 0 ? `${charges} of ${maxCharges} uses${period} left` : `${charges} uses left`;
}

/** Spellbooks in one shape, whether they are the v12 spellcasting items or the older actor data. */
function pf1Spellbooks(actor) {
  const s = actor.system;
  if (s.spells && actor.items.some((i) => i.type === "spellcasting")) {
    return Object.entries(s.spells).filter(([, b]) => b && typeof b === "object" && b.identifier).map(([id, book]) => ({
      id, book, name: actor.items.find((i) => i.type === "spellcasting" && i.system.identifier === id)?.name ?? slugToWords(id)
    }));
  }
  return Object.entries(s.attributes?.spells?.spellbooks ?? {}).filter(([, b]) => b?.inUse)
    .map(([id, book]) => ({ id, book, name: book.name || book.label || slugToWords(book.class || id) }));
}

function slugToWords(key) {
  return String(key).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function pf1SpellbookSection(actor, { id, book, name }, spells) {
  const rows = [];
  const cl = pf1Total(book.cl), concentration = pf1Total(book.concentration ?? book.concentrationBonus);
  if (isNum(cl)) rows.push({ label: "Caster Level", value: cl });
  if (isNum(concentration)) rows.push({ label: "Concentration", value: signed(concentration) });
  const ablMod = get(actor, `system.abilities.${book.ability}.mod`) ?? 0;
  if (book.ability) rows.push({ label: "Casting Ability", value: `${loc(pf1.config.abilities[book.ability] ?? book.ability)} (${signed(ablMod)})` });
  const asf = pf1Total(book.asf);
  if (book.asf?.enabled && asf) rows.push({ label: "Arcane Spell Failure", value: `${asf}%` });
  const usesPoints = book.spellPoints?.enabled ?? book.spellPoints?.useSystem ?? false;
  if (usesPoints) rows.push({ label: "Spell Points", value: `${book.spellPoints.value ?? 0} of ${book.spellPoints.max ?? 0}` });
  const dcFormula = book.dc?.formula ?? book.baseDCFormula;
  const rollData = actor.getRollData();
  for (let lv = 0; lv <= 9; lv++) {
    const level = book.levels?.[lv] ?? book.spells?.[`spell${lv}`] ?? {};
    const known = spells.filter((i) => i.system.spellbook === id && (i.spellLevel ?? i.system.level) === lv).length;
    const max = isNum(level.max) ? level.max : 0;
    if (!known && !(max > 0 && lv <= (highestLevel(actor, id, spells)))) continue;
    const parts = [];
    if (lv === 0 && !book.cantrips?.limited) parts.push("at will");
    else if (max > 0 && !usesPoints) parts.push(`${level.value ?? 0} of ${max} ${book.prepared ? "prepared" : "left"}`);
    const dc = dcFormula ? evalNumber(dcFormula, { ...rollData, sl: lv, ablMod }) : null;
    if (isNum(dc)) parts.push(`DC ${dc}`);
    parts.push(`${known} spell${known === 1 ? "" : "s"}`);
    rows.push({ label: loc(pf1.config.spellLevels?.[lv] ?? `Level ${lv}`), value: parts.join(", ") });
  }
  return { title: `Spellcasting: ${name}`, rows };
}
function highestLevel(actor, id, spells) {
  return Math.max(-1, ...spells.filter((i) => i.system.spellbook === id).map((i) => i.spellLevel ?? i.system.level ?? 0));
}

/** Extra numbers that add-on modules put on a Pathfinder 1e character, when they are there. */
function pf1AddonSections(actor) {
  const s = actor.system;
  const sections = [];
  const sph = s.spheres;
  if (sph) {
    const cls = Object.entries(sph.cl ?? {}), babs = Object.entries(sph.bab ?? {});
    const has = (k) => (pf1Total(sph.talents?.[k]) ?? 0) > 0;
    if (cls.concat(babs).some(([k]) => has(k))) {
      const rows = [];
      if (isNum(pf1Total(sph.msb))) rows.push({ label: "Magic Skill Bonus", value: signed(pf1Total(sph.msb)) });
      if (isNum(pf1Total(sph.msd))) rows.push({ label: "Magic Skill Defense", value: pf1Total(sph.msd) });
      if (isNum(pf1Total(sph.concentration))) rows.push({ label: "Concentration", value: signed(pf1Total(sph.concentration)) });
      const line = (k, what, v) => ({ label: slugToWords(k), value: `${what} ${pf1Total(v) ?? 0}, ${pf1Total(sph.talents[k])} talent${pf1Total(sph.talents[k]) === 1 ? "" : "s"}` });
      for (const [k, v] of cls) if (has(k)) rows.push(line(k, "CL", v));
      for (const [k, v] of babs) if (has(k)) rows.push(line(k, "BAB", v));
      sections.push({ title: "Spheres", rows });
    }
  }
  const cul = s.cultivation;
  if (cul && isNum(cul.kiMax) && Object.values(cul).some((v) => v?.rank > 0)) {
    const rows = cul.kiMax > 0 ? [{ label: "Ki", value: `${cul.ki ?? 0} of ${cul.kiMax}` }] : [];
    for (const [k, v] of Object.entries(cul)) {
      if (v?.rank > 0) rows.push({ label: slugToWords(k), value: `potential ${v.potential}, rank ${v.rank}, ${slugToWords(v.ability)} ${signed(v.mod)}` });
    }
    sections.push({ title: "Cultivation", rows });
  }
  return sections;
}

function extractPf1(actor) {
  const s = actor.system;
  const C = pf1.config;
  const at = s.attributes ?? {};
  const rollData = actor.getRollData();
  const summary = [];
  const add = (label, value) => { if (!isBlank(value)) summary.push({ label, value }); };
  // Players must not learn what an unidentified item is by exporting it.
  const isHidden = (item) => item.system.identified === false && !game.user.isGM;
  const seen = (item) => (isHidden(item) ? attempt(() => item.getName(true), "Unidentified item") : item.name);

  /* Headline */
  const classes = actor.items.filter((i) => i.type === "class");
  add("Class", classes.map((c) => `${c.name} ${attempt(() => c.system.level, 0)}`).join(" / "));
  add(actor.type === "npc" ? "HD" : "Level", pf1Total(at.hd) || pf1Total(s.details?.level)); // the sheet's own Level box shows hit dice
  if (actor.type === "npc") add("CR", attempt(() => pf1.utils.CR.fromNumber(pf1Total(s.details?.cr)), null));
  if (pf1Total(s.details?.mythicTier)) add("Mythic Tier", pf1Total(s.details.mythicTier));
  add("Race", actor.items.find((i) => i.type === "race")?.name);
  add("Alignment", loc(C.alignments?.[s.details?.alignment]) ?? s.details?.alignment);
  const sizeKeys = Object.keys(C.actorSizes ?? {});
  const size = s.traits?.size;
  const sizeKey = typeof size === "string" ? size : isNum(size?.value) ? sizeKeys[size.value] : size?.value ?? size?.base;
  add("Size", loc(C.actorSizes?.[sizeKey]));

  const hp = at.hp ?? {};
  add("HP", `${hp.value ?? "—"} / ${hp.max ?? "—"}${hp.temp ? ` (+${hp.temp} temp)` : ""}${hp.nonlethal ? ` (${hp.nonlethal} nonlethal)` : ""}`);
  const wv = attempt(() => game.settings.get("pf1", "healthConfig")[actor.type === "npc" ? "npc" : "pc"].rules.useWoundsAndVigor, false);
  if (wv) {
    add("Wounds", `${at.wounds?.value ?? "—"} / ${at.wounds?.max ?? "—"}`);
    add("Vigor", `${at.vigor?.value ?? "—"} / ${at.vigor?.max ?? "—"}${at.vigor?.temp ? ` (+${at.vigor.temp} temp)` : ""}`);
  }
  if (isNum(at.mp?.max) && at.mp.max > 0) add("Mana", `${at.mp.value ?? 0} / ${at.mp.max}${at.mp.temp ? ` (+${at.mp.temp} temp)` : ""}`);
  add("AC", `${at.ac?.normal?.total ?? "—"} (touch ${at.ac?.touch?.total ?? "—"}, flat-footed ${at.ac?.flatFooted?.total ?? "—"})`);
  add("CMD", `${at.cmd?.total ?? "—"} (flat-footed ${at.cmd?.flatFootedTotal ?? "—"})`);
  if (pf1Total(at.sr)) add("Spell Resistance", pf1Total(at.sr));
  const bab = pf1Total(at.bab);
  if (isNum(bab)) {
    const iteratives = [bab];
    for (let n = bab - 5; n > 0 && iteratives.length < 4; n -= 5) iteratives.push(n);
    add("BAB", iteratives.map(signed).join("/"));
  }
  add("CMB", signed(pf1Total(at.cmb)));
  add("Initiative", signed(pf1Total(at.init)));
  const mv = s.movement ?? at.speed ?? {};
  const speeds = ["land", "climb", "swim", "burrow", "fly"].filter((k) => pf1Total(mv[k]) > 0).map((k) => {
    let fly = "";
    if (k === "fly") {
      const m = mv.fly.maneuverability;
      const key = typeof m === "string" ? m : Object.entries(C.flyManeuverabilityValues ?? {}).find(([, v]) => v === m)?.[0];
      if (key) fly = ` (${loc(C.flyManeuverabilities?.[key] ?? key)})`;
    }
    return `${k} ${pf1Distance(pf1Total(mv[k]))}${fly}`;
  });
  add("Speed", speeds.join(", "));

  /* Abilities. A creature with no score (an undead's Con) shows a dash, as on the sheet. */
  const abilities = Object.entries(s.abilities ?? {}).map(([key, a]) => {
    const score = a.total === undefined ? a.value : a.total;
    return { label: loc(C.abilities?.[key] ?? key.toUpperCase()), score: score === null ? "—" : score, mod: signed(a.mod ?? 0) };
  });

  /* Sections */
  const sections = [];
  const section = (title, rows) => { const kept = rows.filter((r) => r && !isBlank(r.value)); if (kept.length) sections.push({ title, rows: kept }); };

  section("Saving Throws", Object.entries(at.savingThrows ?? {}).map(([k, sv]) => ({ label: loc(C.savingThrows?.[k]?.label ?? C.savingThrows?.[k] ?? k), value: signed(pf1Total(sv)) })));

  const shared = (at.attack?.shared ?? 0) + (at.attack?.general ?? 0) + (C.sizeMods?.[sizeKey] ?? 0);
  const mod = (k) => get(s, `abilities.${k}.mod`) ?? 0;
  const attackRows = [
    { label: "Melee (basic)", value: signed(shared + (at.attack?.melee ?? 0) + mod(at.attack?.meleeAbility ?? "str")) },
    { label: "Ranged (basic)", value: signed(shared + (at.attack?.ranged ?? 0) + mod(at.attack?.rangedAbility ?? "dex")) }
  ];
  for (const item of actor.items.filter((i) => i.type === "attack" || i.type === "weapon").sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))) {
    const actions = pf1Actions(item);
    for (const action of actions) {
      const text = attempt(() => pf1ActionText(actor, item, action), "");
      const many = actions.length > 1 && action.name && action.name !== item.name;
      const off = item.type === "weapon" && item.system.equipped === false ? " (not equipped)" : "";
      if (text) attackRows.push({ id: `${item.id}.${action.id ?? action._id}`, label: `${seen(item)}${many ? `: ${action.name}` : ""}${off}`, value: text });
    }
  }
  section("Attacks", attackRows);

  const skillIds = attempt(() => actor.allSkills, Object.keys(s.skills ?? {}));
  // In pf1 12 skills are items. If a skill is on the actor twice, only the first copy gets
  // totals and shows on the sheet, while getSkillInfo() returns the empty second one.
  const skillItems = new Map();
  for (const i of actor.items) {
    const id = i.type === "skill" ? i.system.fullIdentifier ?? i.system.identifier : null;
    if (id && !skillItems.has(id)) skillItems.set(id, i.system);
  }
  const skills = skillIds.map((id) => attempt(() => {
    const sk = skillItems.get(id) ?? actor.getSkillInfo(id);
    const notes = [];
    if (sk.rank) notes.push(`${sk.rank} rank${sk.rank === 1 ? "" : "s"}`);
    if (sk.cs) notes.push("class skill");
    if (sk.rt && !sk.rank) notes.push("trained only");
    return { id, label: sk.fullName ?? sk.name ?? id, value: `${signed(sk.mod)}${notes.length ? ` (${notes.join(", ")})` : ""}` };
  }, null)).filter(Boolean).sort((a, b) => a.label.localeCompare(b.label));
  section("Skills", skills);

  const names = (trait) => attempt(() => (trait?.names ? [...trait.names] : [...(trait?.value ?? []), trait?.custom].filter(Boolean)).join(", "), "");
  const resist = (key) => attempt(() => Object.values(actor.parseResistances(key)).join(", "), "");
  const senses = Object.entries(s.traits?.senses ?? {}).map(([k, v]) => {
    const label = loc(C.senses?.[k]) ?? k;
    if (k === "custom") return v || null;
    if (k === "ll") return v?.enabled ? label : null;
    if (v === true) return label;
    const n = pf1Total(v);
    return isNum(n) && n > 0 ? `${label} ${pf1Distance(n)}` : null;
  }).filter(Boolean).join(", ");
  section("Defenses and Traits", [
    { label: "Senses", value: senses },
    { label: "Damage Reduction", value: resist("dr") },
    { label: "Energy Resistance", value: resist("eres") },
    { label: "Condition Resistance", value: s.traits?.cres },
    { label: "Damage Immunity", value: names(s.traits?.di) },
    { label: "Condition Immunity", value: names(s.traits?.ci) },
    { label: "Vulnerability", value: names(s.traits?.dv) },
    { label: "Regeneration", value: s.traits?.regen },
    { label: "Fast Healing", value: s.traits?.fastHealing },
    { label: "Hardness", value: s.traits?.hardness || "" },
    { label: "Negative Levels", value: at.energyDrain || "" },
    { label: "Reach", value: isNum(s.traits?.reach?.total?.melee) ? pf1Distance(s.traits.reach.total.melee) : "" },
    { label: "Armor Check Penalty", value: pf1Total(at.acp) ? `-${Math.abs(pf1Total(at.acp))}` : "" },
    { label: "Max Dex Bonus", value: isNum(at.maxDexBonus) ? signed(at.maxDexBonus) : "" },
    { label: "Creature Type", value: [names(s.traits?.creatureTypes), names(s.traits?.creatureSubtypes)].filter(Boolean).join(": ") },
    { label: "Languages", value: names(s.traits?.languages) },
    { label: "Weapon Proficiencies", value: names(s.traits?.weaponProf) },
    { label: "Armor Proficiencies", value: names(s.traits?.armorProf) }
  ]);

  const harm = Object.entries(s.abilities ?? {}).flatMap(([k, a]) => [["damage", "damage"], ["drain", "drain"], ["userPenalty", "penalty"]]
    .filter(([p]) => a[p]).map(([p, word]) => ({ label: `${loc(C.abilities?.[k] ?? k)} ${word}`, value: Math.abs(a[p]) })));
  section("Ability Damage, Drain and Penalties", harm);

  const spells = actor.items.filter((i) => i.type === "spell");
  for (const book of pf1Spellbooks(actor)) {
    if (!spells.some((i) => i.system.spellbook === book.id)) continue;
    const sec = attempt(() => pf1SpellbookSection(actor, book, spells), null);
    if (sec) sections.push(sec);
  }
  sections.push(...attempt(() => pf1AddonSections(actor), []));

  const active = [...(actor.statuses ?? [])].map((id) => attempt(() => pf1.registry.conditions.get(id)?.name, null)).filter(Boolean);
  const buffs = actor.items.filter((i) => i.type === "buff" && i.isActive).map((i) => i.name);
  section("Active Right Now", [{ label: "Buffs", value: buffs.join(", ") }, { label: "Conditions", value: active.join(", ") }]);

  section("Money", [["currency", ""], ["altCurrency", "weightless "]].flatMap(([key, word]) =>
    Object.entries(s[key] ?? {}).filter(([, v]) => v).map(([k, v]) => ({ label: `${word}${k}`.replace(/^\w/, (c) => c.toUpperCase()), value: v.toLocaleString() }))));

  const enc = at.encumbrance ?? {};
  section("Carrying", [
    { label: "Carried", value: isNum(enc.carriedWeight) ? `${Math.round(enc.carriedWeight * 100) / 100} ${pf1WeightUnit()}` : "" },
    ...["light", "medium", "heavy"].map((k) => ({ label: `${slugToWords(k)} load up to`, value: isNum(enc.levels?.[k]) ? `${enc.levels[k]} ${pf1WeightUnit()}` : "" }))
  ]);

  const d = s.details ?? {};
  section("Details", [
    { label: "Experience", value: isNum(d.xp?.value) && d.xp.value ? `${d.xp.value.toLocaleString()}${isNum(d.xp.max) ? ` of ${d.xp.max.toLocaleString()}` : ""}` : "" },
    ...["gender", "age", "height", "weight", "deity"].map((k) => ({ label: slugToWords(k), value: typeof d[k] === "string" ? d[k] : "" }))
  ]);

  /* Items. Skills and spellbooks are items in pf1 12, and are already covered above. */
  const books = Object.fromEntries(pf1Spellbooks(actor).map((b) => [b.id, b.name]));
  const groupOf = (item) => {
    if (item.type === "feat") return loc(C.featTypesPlurals?.[item.subType] ?? C.featTypes?.[item.subType]) ?? itemTypeLabel("feat");
    if (item.type === "spell") return `Spells: ${books[item.system.spellbook] ?? slugToWords(item.system.spellbook ?? "other")}, ${loc(C.spellLevels?.[item.spellLevel ?? item.system.level] ?? "")}`;
    return itemTypeLabel(item.type);
  };
  const order = ["class", "race", "feat", "spell", "attack", "weapon", "equipment", "implant", "consumable", "ammo", "container", "loot", "buff"];
  const rank = (i) => { const n = order.indexOf(i.type); return n < 0 ? order.length : n; };
  const groups = new Map();
  const listed = actor.items.filter((i) => i.type !== "skill" && i.type !== "spellcasting").sort((a, b) =>
    rank(a) - rank(b)
    || (a.type === "spell" ? String(a.system.spellbook).localeCompare(String(b.system.spellbook)) || (a.spellLevel ?? 0) - (b.spellLevel ?? 0) || a.name.localeCompare(b.name) : 0)
    || (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name));
  for (const item of listed) {
    const title = groupOf(item);
    if (!groups.has(title)) groups.set(title, []);
    const hidden = isHidden(item);
    const text = hidden ? get(item, "system.description.unidentified") : get(item, "system.description.value");
    groups.get(title).push({ id: item.id, name: seen(item), detail: attempt(() => pf1ItemDetail(actor, item, hidden), genericItemDetail(item)), description: resolveInlineMaths(text, () => attempt(() => item.getRollData(), rollData)) });
  }
  const items = [...groups].map(([title, list]) => ({ title, items: list }));

  const bio = resolveInlineMaths(get(s, "details.biography.value") ?? "", rollData);
  const notes = resolveInlineMaths(get(s, "details.notes.value") ?? "", rollData);
  return { summary, abilities, sections, items, biography: [bio, notes && `<h3>Notes</h3>${notes}`].filter(Boolean).join("\n") };
}

function pf1ItemDetail(actor, item, hidden) {
  const sys = item.system, parts = [];
  if (item.type === "class") {
    parts.push(`level ${sys.level ?? 0}`);
    const kind = loc(pf1.config.classTypes?.[item.subType]);
    if (kind) parts.push(kind);
    if (isNum(sys.hd) && sys.hd > 0) parts.push(`d${sys.hd} hit die`);
    if (isNum(sys.hp) && sys.hp > 0) parts.push(`${sys.hp} HP from this class`);
    return parts.join(", ");
  }
  if (item.type === "buff") {
    parts.push(item.isActive ? "ACTIVE" : "off");
    if (sys.level) parts.push(`level ${sys.level}`);
  }
  if (item.type === "spell") {
    const book = pf1Spellbooks(actor).find((b) => b.id === sys.spellbook)?.book;
    const prepared = book?.prepared ?? (book?.spellPreparationMode && book.spellPreparationMode !== "spontaneous");
    const prep = sys.preparation ?? {};
    if (prepared && (item.spellLevel ?? sys.level) > 0) parts.push(`${prep.value ?? 0} of ${prep.max ?? 0} prepared`);
    if (sys.atWill) parts.push("at will");
    const school = loc(pf1.config.spellSchools?.[sys.school]);
    if (school) parts.push(school);
  }
  if (isNum(sys.quantity) && sys.quantity !== 1) parts.push(`×${sys.quantity}`);
  if (sys.equipped) parts.push("equipped");
  if (hidden) return parts.concat("unidentified").join(", ");
  if (item.type === "feat" && attempt(() => item.isActive, true) === false) parts.push("turned off");
  if (item.type === "equipment" && (sys.armor?.total ?? sys.armor?.value) && (item.subType === "armor" || item.subType === "shield")) {
    parts.push(`${signed(sys.armor.total ?? sys.armor.value + (sys.armor.enh ?? 0))} AC`);
    if (isNum(sys.armor.dex)) parts.push(`max Dex ${signed(sys.armor.dex)}`);
    if (sys.armor.acp) parts.push(`check penalty -${Math.abs(sys.armor.acp)}`);
  }
  if (item.type !== "spell") { const uses = pf1Uses(item); if (uses) parts.push(uses); }
  if (item.type !== "attack" && item.type !== "weapon") {
    const action = attempt(() => item.defaultAction, null);
    const text = action && (action.hasAttack || action.hasDamage || action.hasSave || item.type === "spell") ? attempt(() => pf1ActionText(actor, item, action), "") : "";
    if (text) parts.push(text);
  }
  const weight = sys.weight?.total;
  if (attempt(() => item.isPhysical, false) && isNum(weight) && weight > 0) parts.push(pf1Weight(weight));
  return parts.join(", ");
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

const EXTRACTORS = { dnd5e: extractDnd5e, pf2e: extractPf2e, pf1: extractPf1 };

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

export function toHTML(d, { descriptions = true } = {}) {
  const e = escapeHTML;
  const summary = d.summary.map((r) => `<div class="stat"><span>${e(r.label)}</span><strong>${e(r.value)}</strong></div>`).join("");
  const abilities = d.abilities.map((a) => `<div class="ability"><span>${e(a.label)}</span><strong>${e(isBlank(a.score) ? a.mod : a.score)}</strong>${isBlank(a.score) ? "" : `<em>${e(a.mod)}</em>`}</div>`).join("");
  const sections = d.sections.map((sec) => `<section class="table"><h2>${e(sec.title)}</h2><table>${sec.rows.map((r) => `<tr><td>${e(r.label)}</td><td${String(r.value).length > 40 ? ' class="long"' : ""}>${e(r.value)}</td></tr>`).join("")}</table></section>`).join("");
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
  td.long { white-space: normal; }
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
</body>
</html>`;
}

/* -------------------------------------------- */
/*  PDF renderer (file download, no printing)    */
/* -------------------------------------------- */

/*
 * The PDF is drawn directly from the sheet data with the bundled jsPDF library
 * (lib/jspdf.umd.min.js, MIT licence). It is built in memory and handed to the
 * browser as a normal file download. No new window, no print dialog, no CDN.
 */

let jsPDFLoading = null;

/** Load the bundled jsPDF once, on first use, and return its jsPDF class. */
function loadJsPDF() {
  if (globalThis.jspdf?.jsPDF) return Promise.resolve(globalThis.jspdf.jsPDF);
  jsPDFLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("../lib/jspdf.umd.min.js", import.meta.url).href;
    // jsPDF's loader registers itself with an AMD loader instead of as a global if one
    // is present (some modules add one). Hide it while jsPDF loads so we get the global.
    const amdDefine = globalThis.define;
    const hasAMD = typeof amdDefine === "function" && amdDefine.amd;
    if (hasAMD) globalThis.define = undefined;
    const restore = () => { if (hasAMD) globalThis.define = amdDefine; };
    script.onload = () => {
      restore();
      if (globalThis.jspdf?.jsPDF) resolve(globalThis.jspdf.jsPDF);
      else reject(new Error("jsPDF loaded but did not set window.jspdf"));
    };
    script.onerror = () => { restore(); reject(new Error(`Could not load ${script.src}`)); };
    document.head.append(script);
  }).catch((err) => { jsPDFLoading = null; throw err; });
  return jsPDFLoading;
}

/* jsPDF's built-in fonts only cover Western European characters. Swap the symbols
   the exporter itself uses for plain ones, and anything else outside that set for "?". */
const PDF_CHAR_MAP = {
  "\u2014": "-", "\u2013": "-", "\u2212": "-", "\u2018": "'", "\u2019": "'", "\u201C": '"', "\u201D": '"',
  "\u2026": "...", "\u203A": ">", "\u2039": "<", "\u2022": "-", "\u00A0": " ", "\t": " ", "\r": "",
  "\u25C6": "(Exp)", "\u25CF": "(Prof)", "\u25D0": "(Half)"
};
function pdfText(value) {
  return String(value ?? "").normalize("NFC").replace(/[\s\S]/gu, (c) => PDF_CHAR_MAP[c] ?? (c.codePointAt(0) > 0xff ? "?" : c));
}

/** Turn the actor portrait into a small JPEG for the PDF. Returns null if it can't. */
async function portraitDataURL(src) {
  if (!src || src.includes("mystery-man")) return null;
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("portrait timed out")), 4000);
      img.onload = () => { clearTimeout(timer); resolve(); };
      img.onerror = () => { clearTimeout(timer); reject(new Error("portrait failed to load")); };
      img.src = absoluteURL(src);
    });
    const size = 240;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size, size);
    const scale = Math.max(size / img.naturalWidth, size / img.naturalHeight); // cover-fit, centred
    const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
    ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch (err) {
    console.warn(`${MODULE_ID} | Skipping portrait in PDF`, err);
    return null;
  }
}

/**
 * Build a PDF of the sheet.
 * @param {object} d   Sheet data from buildSheetData()
 * @returns {Promise<ArrayBuffer>} the PDF file's bytes
 */
export async function toPDF(d, { descriptions = true } = {}) {
  const JsPDF = await loadJsPDF();
  const doc = new JsPDF({ unit: "pt", format: "letter", compress: true });
  doc.setProperties({ title: pdfText(d.name), subject: "Character sheet", creator: "Character Sheet Exporter for Foundry VTT" });

  const INK = [29, 26, 23], MUTED = [107, 99, 91], RULE = [216, 208, 196], ACCENT = [122, 46, 31];
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 40;                 // page margin
  const CW = W - 2 * M;         // content width
  const BOTTOM = H - M - 12;    // keep room for the footer
  let y = M;

  const font = (style = "normal", size = 10, color = INK) => {
    doc.setFont("helvetica", style);
    doc.setFontSize(size);
    doc.setTextColor(...color);
  };
  const lineH = (size) => size * 1.3;
  const ensure = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = M; } };
  const wrap = (text, width) => doc.splitTextToSize(pdfText(text), width);
  const writeLines = (lines, x, size) => {
    for (const line of lines) {
      ensure(lineH(size));
      doc.text(line, x, y + size);
      y += lineH(size);
    }
  };
  const heading = (title) => {
    ensure(40); // heading plus at least one line under it
    y += 6;
    font("bold", 11, ACCENT);
    doc.text(pdfText(title).toUpperCase(), M, y + 11);
    doc.setDrawColor(...RULE);
    doc.setLineWidth(0.6);
    doc.line(M, y + 15, M + CW, y + 15);
    y += 22;
  };

  /* ---- Header ---- */
  const portrait = await portraitDataURL(d.img);
  let textX = M;
  const headTop = y;
  if (portrait) {
    doc.addImage(portrait, "JPEG", M, y, 72, 72);
    doc.setDrawColor(...RULE);
    doc.setLineWidth(0.6);
    doc.rect(M, y, 72, 72);
    textX = M + 86;
  }
  font("bold", 22, ACCENT);
  const nameLines = wrap(d.name, W - M - textX);
  nameLines.forEach((line, i) => doc.text(line, textX, y + 22 + i * 26));
  font("italic", 10, MUTED);
  doc.text(pdfText(`${d.system} · ${d.type}`), textX, y + 22 + nameLines.length * 26 - 6);
  y = Math.max(portrait ? headTop + 72 : 0, y + 22 + nameLines.length * 26) + 8;
  doc.setDrawColor(...ACCENT);
  doc.setLineWidth(1.5);
  doc.line(M, y, M + CW, y);
  y += 12;

  /* ---- Summary boxes (3 per row) ---- */
  if (d.summary.length) {
    const cols = 3, gap = 8, bw = (CW - gap * (cols - 1)) / cols;
    for (let i = 0; i < d.summary.length; i += cols) {
      const row = d.summary.slice(i, i + cols).map((r) => {
        font("bold", 11);
        return { label: pdfText(r.label).toUpperCase(), lines: wrap(r.value, bw - 12) };
      });
      const bh = 20 + Math.max(...row.map((r) => r.lines.length)) * lineH(11);
      ensure(bh + gap);
      row.forEach((r, j) => {
        const x = M + j * (bw + gap);
        doc.setDrawColor(...RULE);
        doc.setLineWidth(0.6);
        doc.roundedRect(x, y, bw, bh, 3, 3);
        font("normal", 7, MUTED);
        doc.text(r.label, x + 6, y + 11);
        font("bold", 11);
        r.lines.forEach((line, k) => doc.text(line, x + 6, y + 24 + k * lineH(11)));
      });
      y += bh + gap;
    }
  }

  /* ---- Ability boxes (up to 6 per row) ---- */
  if (d.abilities.length) {
    const cols = Math.min(6, d.abilities.length), gap = 8, bw = (CW - gap * (cols - 1)) / cols, bh = 52;
    y += 4;
    for (let i = 0; i < d.abilities.length; i += cols) {
      ensure(bh + gap);
      d.abilities.slice(i, i + cols).forEach((a, j) => {
        const x = M + j * (bw + gap), cx = x + bw / 2;
        doc.setDrawColor(...RULE);
        doc.setLineWidth(0.6);
        doc.roundedRect(x, y, bw, bh, 4, 4);
        font("normal", 7, MUTED);
        doc.text(wrap(a.label, bw - 6)[0] ?? "", cx, y + 11, { align: "center" });
        font("bold", 16);
        doc.text(pdfText(isBlank(a.score) ? a.mod : a.score), cx, y + 32, { align: "center" });
        if (!isBlank(a.score)) {
          font("normal", 9, MUTED);
          doc.text(pdfText(a.mod), cx, y + 45, { align: "center" });
        }
      });
      y += bh + gap;
    }
  }

  /* ---- Key/value sections, two columns per row ---- */
  const colGap = 24, colW = (CW - colGap) / 2;
  const layoutRow = (r) => {
    font("normal", 9);
    const value = pdfText(r.value);
    const valueW = doc.getTextWidth(value);
    if (valueW > colW * 0.5) {
      // long value: label on its own line, value wrapped under it
      return { stacked: true, labelLines: wrap(r.label, colW), valueLines: wrap(value, colW - 8) };
    }
    return { stacked: false, labelLines: wrap(r.label, colW - valueW - 8), value };
  };
  const rowHeight = (row) => (row.stacked ? row.labelLines.length + row.valueLines.length : row.labelLines.length) * lineH(9) + 3;
  const drawRow = (row, x, top) => {
    let ly = top;
    font("normal", 9);
    row.labelLines.forEach((line) => { doc.text(line, x, ly + 9); ly += lineH(9); });
    if (row.stacked) {
      font("normal", 9, MUTED);
      row.valueLines.forEach((line) => { doc.text(line, x + 8, ly + 9); ly += lineH(9); });
    } else {
      font("bold", 9);
      doc.text(row.value, x + colW, top + 9, { align: "right" });
    }
  };
  for (const sec of d.sections) {
    heading(sec.title);
    const rows = sec.rows.map(layoutRow);
    for (let i = 0; i < rows.length; i += 2) {
      const pair = rows.slice(i, i + 2);
      const h = Math.max(...pair.map(rowHeight));
      ensure(h);
      pair.forEach((row, j) => drawRow(row, M + j * (colW + colGap), y));
      doc.setDrawColor(...RULE);
      doc.setLineWidth(0.4);
      doc.setLineDashPattern([1, 2], 0);
      pair.forEach((_, j) => { const x = M + j * (colW + colGap); doc.line(x, y + h - 1, x + colW, y + h - 1); });
      doc.setLineDashPattern([], 0);
      y += h + 2;
    }
  }

  /* ---- Items ---- */
  for (const group of d.items) {
    heading(group.title);
    for (const it of group.items) {
      font("bold", 10);
      const nameText = pdfText(it.name);
      const nameW = doc.getTextWidth(nameText);
      const detail = it.detail ? pdfText(` - ${it.detail}`) : "";
      font("italic", 9, MUTED);
      const fitsOnOneLine = nameW + doc.getTextWidth(detail) <= CW;
      if (fitsOnOneLine) {
        ensure(lineH(10) + 2);
        font("bold", 10);
        doc.text(nameText, M, y + 10);
        if (detail) { font("italic", 9, MUTED); doc.text(detail, M + nameW, y + 10); }
        y += lineH(10) + 2;
      } else {
        font("bold", 10);
        writeLines(wrap(it.name, CW), M, 10);
        if (detail) { font("italic", 9, MUTED); writeLines(wrap(it.detail, CW - 12), M + 12, 9); }
        y += 2;
      }
      if (descriptions && it.description) {
        const text = htmlToText(it.description, { markdown: false });
        if (text) {
          font("normal", 8.5, [58, 52, 46]);
          for (const para of text.split("\n")) {
            if (!para.trim()) { y += 4; continue; }
            writeLines(wrap(para, CW - 12), M + 12, 8.5);
          }
          y += 4;
        }
      }
    }
  }

  /* ---- Biography ---- */
  if (d.biography) {
    const bio = htmlToText(d.biography, { markdown: false });
    if (bio) {
      heading("Biography");
      font("normal", 10);
      for (const para of bio.split("\n")) {
        if (!para.trim()) { y += 5; continue; }
        writeLines(wrap(para, CW), M, 10);
      }
    }
  }

  /* ---- Footer on every page ---- */
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    font("normal", 8, MUTED);
    doc.text(pdfText(`Exported from Foundry VTT · ${d.exported}`), M, H - M + 8);
    doc.text(`Page ${p} of ${pages}`, W - M, H - M + 8, { align: "right" });
  }

  return doc.output("arraybuffer");
}

/* -------------------------------------------- */
/*  Public export API                           */
/* -------------------------------------------- */

/**
 * Export an actor.
 * @param {Actor} actor
 * @param {"markdown"|"html"|"pdf"|"json"} format   ("print" is accepted as an old name for "pdf")
 * @param {{descriptions?: boolean}} [options]
 */
export async function exportActor(actor, format = "markdown", { descriptions = true } = {}) {
  const name = slug(actor.name);
  if (format === "print") format = "pdf"; // old macros and saved settings: never print, make a PDF instead
  await cacheLinkNames(actor);
  switch (format) {
    case "json": {
      const payload = { sheet: buildSheetData(actor), document: actor.toObject() };
      saveFile(JSON.stringify(payload, null, 2), "application/json", `${name}.json`);
      break;
    }
    case "html":
      saveFile(toHTML(buildSheetData(actor), { descriptions }), "text/html", `${name}.html`);
      break;
    case "pdf": {
      ui.notifications.info(t("PDFBuilding", { name: actor.name }));
      try {
        const bytes = await toPDF(buildSheetData(actor), { descriptions });
        saveFile(bytes, "application/pdf", `${name}.pdf`);
      } catch (err) {
        console.error(`${MODULE_ID} | PDF export failed`, err);
        return ui.notifications.error(t("PDFFailed"));
      }
      break;
    }
    default:
      saveFile(toMarkdown(buildSheetData(actor), { descriptions }), "text/markdown", `${name}.md`);
  }
  ui.notifications.info(t("Exported", { name: actor.name, format: format.toUpperCase() }));
}

/** Export every character the user can see into a single Markdown file. */
export async function exportAll({ type = "character", descriptions = false } = {}) {
  const actors = game.actors.filter((a) => (!type || a.type === type) && a.testUserPermission(game.user, "OBSERVER"));
  if (descriptions) for (const a of actors) await cacheLinkNames(a);
  const md = actors.map((a) => toMarkdown(buildSheetData(a), { descriptions })).join("\n\n---\n\n");
  saveFile(md, "text/markdown", `${slug(game.world.title)}_characters.md`);
  ui.notifications.info(t("Exported", { name: `${actors.length} actors`, format: "MARKDOWN" }));
}

/** Show the format-picker dialog, then export. */
export async function promptExport(actor) {
  let fallback = game.settings.get(MODULE_ID, "defaultFormat");
  if (!FORMATS.includes(fallback)) fallback = fallback === "print" ? "pdf" : "markdown"; // old "print" setting
  const labels = { markdown: t("Markdown"), html: t("HTML"), pdf: t("PDF"), json: t("JSON") };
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
    choices: { markdown: "SHEETEXPORT.Markdown", html: "SHEETEXPORT.HTML", pdf: "SHEETEXPORT.PDF", json: "SHEETEXPORT.JSON" },
    default: "markdown"
  });

  // Expose an API for macros: game.modules.get("sheet-exporter").api.exportActor(actor, "html")
  game.modules.get(MODULE_ID).api = { exportActor, exportAll, promptExport, buildSheetData, cacheLinkNames, toMarkdown, toHTML, toPDF };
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
