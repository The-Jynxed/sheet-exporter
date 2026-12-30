# Changelog

## 1.2.0

- **Pathfinder 1e now has its own layout.** Before this, Pathfinder 1e characters came out as a list of saved fields, with most of the numbers missing, because Pathfinder works those out while the game is running and never saves them. The export now reads the finished totals:
  - level, class levels, HP, mana, AC (touch and flat-footed), CMD, spell resistance, BAB, CMB, initiative and speeds
  - ability scores and modifiers after bonuses, and any ability damage, drain or penalties
  - saving throws
  - every attack with its bonuses, damage, crit and range
  - every skill with its total, ranks and class-skill mark
  - caster level, concentration, spell DCs, and slots, prepared spells or spell points
  - senses, damage reduction, resistances, immunities, languages, proficiencies
  - uses left, quantities, weights, armor, carrying limits and money
  - which buffs and conditions are on, since they change the totals
  - Spheres and Cultivation totals, when those add-ons are in use
- Items are grouped the way the Pathfinder sheet groups them (class features, feats, traits, spells by level). Skills are no longer listed a second time as items.
- **Links inside descriptions show the linked name** instead of a random id, in every game system. A link to something that no longer exists says "(missing link)".
- Small sums inside Pathfinder descriptions show their result.
- Players exporting an unidentified Pathfinder item get its unidentified name and description only.
- Long values wrap in the HTML export instead of running off the page.
- D&D 5e, Pathfinder 2e and the generic layout for other systems are otherwise unchanged.

## 1.1.0

- **Removed the Print option.** It opened a new tab and called the browser's print dialog automatically, which could freeze or crash the browser. Nothing in the module calls `window.print()` or opens a print window any more.
- **Added Export PDF.** Saves the sheet as a `.pdf` file download, built in the browser with the bundled jsPDF library (no internet needed). Includes the portrait when it can load it, headline stats, ability scores, all sections, items with descriptions (if ticked), biography, and page numbers.
- Macros and saved settings that still say `"print"` now make a PDF instead.
- Added `toPDF` to the module API.

## 1.0.1

- Foundry v14 support.

## 1.0.0

- First release: Markdown, HTML, Print and JSON export.
