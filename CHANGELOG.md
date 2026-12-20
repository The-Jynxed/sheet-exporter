# Changelog

## 1.1.0

- **Removed the Print option.** It opened a new tab and called the browser's print dialog automatically, which could freeze or crash the browser. Nothing in the module calls `window.print()` or opens a print window any more.
- **Added Export PDF.** Saves the sheet as a `.pdf` file download, built in the browser with the bundled jsPDF library (no internet needed). Includes the portrait when it can load it, headline stats, ability scores, all sections, items with descriptions (if ticked), biography, and page numbers.
- Macros and saved settings that still say `"print"` now make a PDF instead.
- Added `toPDF` to the module API.

## 1.0.1

- Foundry v14 support.

## 1.0.0

- First release: Markdown, HTML, Print and JSON export.
