# 2026-07-18 — Sticky Bottom Action Bar + Table Sort

## Goal

Improve dashboard UX by making the "Combinar en PDF" and "Descargar PDFs" actions always visible (sticky bottom bar) and adding sort by Doc/Fecha to the table.

## Requirements

1. **Sticky bottom action bar**: Fixed bar at bottom of screen, always visible while scrolling
2. **Table sort**: Click "Doc" or "Fecha" headers to sort ascending/descending

## Design

### Sticky Bottom Bar

- Replace the current `.acciones` div (below table, disappears on scroll) with a `position: fixed; bottom: 0` bar
- Shows: selection count, PDF count, action buttons (Reintentar, Descargar, Combinar)
- Buttons enable/disable based on selection (Combinar requires 2+ PDFs)
- `backdrop-filter: blur` for semi-transparent background
- Add `padding-bottom: 70px` to `.dashboard` to prevent content from being hidden

### Table Sort

- Variables: `sortField` (null/doc/fecha), `sortDir` (asc/desc)
- `toggleSort(field)`: alternate ASC→DESC→none, update render
- Sort is client-side on `facturasCache`
- Visual indicator: ▲/▼ arrows on active header
- Doc sort: `parseInt(f.key.split('-')[1])`
- Date sort: `new Date(f.fecha).getTime()`
- State preserved across 10s refresh cycles

## Files Modified

- `servicio-guias.mjs`: Inline CSS/JS in `servirDashboard()` function

## Verification

1. Dashboard loads at `/dashboard`
2. Select 2+ items → sticky bar shows with active buttons
3. Click "Combinar en PDF" → combined PDF opens in new tab
4. Click "Doc" header → sorts ascending, click again → descending, again → normal
5. Click "Fecha" header → same behavior
6. Scroll the table → sticky bar remains visible at bottom
