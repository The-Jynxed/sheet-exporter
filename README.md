# Character Sheet Exporter (Foundry VTT)

Export any actor's character sheet to:

- **Markdown** (`.md`): for Obsidian, Notion, Discord, or session notes
- **HTML** (`.html`): a styled, standalone sheet you can open in any browser
- **PDF** (`.pdf`): a styled sheet saved straight to a PDF file. It downloads like the other formats. Nothing opens a print dialog or sends anything to a printer.
- **JSON** (`.json`): a simplified sheet summary plus the full actor document

Works with any game system. **Pathfinder 1e**, **D&D 5e** and **Pathfinder 2e** get dedicated layouts (class/level, HP, AC, abilities, saves, skills, spells, inventory). The Pathfinder 1e layout reads the same finished totals the character sheet shows, so buffs that are switched on are included; the export lists them under *Active Right Now*. Other systems use a generic layout that lists the system's data fields and groups items by type.

## Install

In Foundry's setup screen, go to **Add-on Modules → Install Module**, paste this into **Manifest URL**, and click **Install**:

```
https://github.com/The-Jynxed/sheet-exporter/releases/latest/download/module.json
```

Then open your world and enable **Character Sheet Exporter** in *Manage Modules*.

To install by hand instead, download `sheet-exporter.zip` from the [latest release](https://github.com/The-Jynxed/sheet-exporter/releases/latest) and unzip it into `Data/modules/sheet-exporter/`.

## Use

- Open a character sheet and click **Export Sheet** in the header. On v13 and v14 sheets it's in the ⋮ controls menu.
- Or right-click an actor in the Actors sidebar and choose **Export Sheet**.
- Players can export any actor they have at least Observer permission on.
- Set the format that's selected by default under *Configure Settings → Character Sheet Exporter*.

## Macros

```js
const api = game.modules.get("sheet-exporter").api;
api.exportActor(_token?.actor ?? game.user.character, "html");   // "markdown" | "html" | "pdf" | "json"
api.exportAll({ type: "character" });                              // every visible character, one Markdown file
```

## PDF notes

- The PDF is built in your browser with [jsPDF](https://github.com/parallax/jsPDF) 4.2.1, which is bundled in `lib/` (MIT licence, see `lib/jspdf-LICENSE.txt`). Nothing is loaded from the internet, so it works on an offline server.
- jsPDF is only loaded the first time you export a PDF.
- The PDF uses a built-in font that covers English and Western European letters. Other scripts (for example Japanese or Cyrillic) show as `?`.
- Old macros that ask for `"print"` now get a PDF download instead.

## Compatibility

Foundry v12, v13 and v14. The Pathfinder 1e layout was checked with Pathfinder 1e 12.1 on Foundry v14.
