# Character Sheet Exporter (Foundry VTT)

Export any actor's character sheet to:

- **Markdown** (`.md`): for Obsidian, Notion, Discord, or session notes
- **HTML** (`.html`): a styled, standalone sheet you can open in any browser
- **Print / Save as PDF**: opens the styled sheet in a new tab and opens the print dialog
- **JSON** (`.json`): a simplified sheet summary plus the full actor document

Works with any game system. **D&D 5e** and **Pathfinder 2e** get dedicated layouts (class/level, HP, AC, abilities, saves, skills, spells, inventory). Other systems use a generic layout that lists the system's data fields and groups items by type.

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
api.exportActor(_token?.actor ?? game.user.character, "html");   // "markdown" | "html" | "print" | "json"
api.exportAll({ type: "character" });                              // every visible character, one Markdown file
```

## Compatibility

Foundry v12, v13 and v14.
