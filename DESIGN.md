# Design System: Universal Video Workbench

## 1. Visual Theme & Atmosphere

This is a desktop creative tool, not an administration dashboard. The interface should feel like a quiet post-production studio: dark, precise, spacious where users choose work, dense only where they edit it.

- Design variance: 6/10. Offset composition without decorative chaos.
- Motion intensity: 6/10. Spring-based route, panel, drop, and selection feedback.
- Visual density: 6/10. Balanced portal, compact canvas controls.
- Theme lock: one dark graphite theme across authentication, portal, and canvas.
- Product hierarchy: authentication, project portal, then a project-only canvas.

## 2. Color Palette & Roles

- **Studio Black** (`#101312`) - application and canvas background.
- **Graphite Surface** (`#171B1A`) - side panels and primary surfaces.
- **Raised Graphite** (`#1E2421`) - selected and elevated controls.
- **Quiet Border** (`#2C3531`) - structural separators, never decorative grids.
- **Paper White** (`#F0F4F1`) - primary text and high-contrast icons.
- **Muted Sage** (`#98A49E`) - secondary copy and metadata.
- **Signal Green** (`#48A983`) - the only accent, used for primary actions, focus, selection, and valid drop targets.
- **Danger Clay** (`#D77762`) - semantic destructive and error states only, never decorative.

No pure black, pure white, purple glow, blue neon, or mixed warm and cool neutral systems.

## 3. Typography Rules

- **Display and UI:** Geist Variable, self-hosted with `font-display: swap`.
- **Metadata:** Geist Mono Variable, used only for IDs, timings, zoom, and node type labels.
- **Chinese fallback:** `PingFang SC`, `Microsoft YaHei UI`, then sans-serif.
- Body text is at least 14px. Form controls and key navigation are 15px or larger.
- Headings use weight, tracking, and spacing for hierarchy. No oversized dashboard headlines.
- Apply platform font smoothing and disable synthetic bold or italic rendering.
- Serif and Inter are not used.

## 4. Component Styling

- **Shape system:** surfaces 16-18px, inputs and buttons 10px, filter pills fully rounded. No arbitrary radius variation.
- **Buttons:** minimum 40px high, one-line labels, tactile `scale(.98)` active feedback, no outer glow.
- **Inputs:** visible label above, graphite fill, strong text contrast, Signal Green focus ring.
- **Panels:** use background contrast and one structural border. Avoid a bordered card inside another bordered card.
- **Project rows:** editorial list with thumbnail field and sparse dividers, not equal dashboard cards.
- **Asset tiles:** media-first previews with name, format, folder, and contextual actions below the preview.
- **Nodes:** compact but readable. Selected nodes use an accent edge and subtle raised surface, not a halo.
- **Node runtime:** queued, submitting, running, completed, blocked, failed, review, and cancelled states use explicit text. Failed nodes show the concrete reason inline.
- **Generated output:** image nodes keep the resolved prompt above the generated image and show the artifact filename as the output item. Text nodes show both input and output summaries.
- **Run diagnostics:** errors expose a safe error code, plain-language reason, suggested action, and retry availability. Uncertain paid submissions never offer direct retry.
- **Empty states:** include a concrete next action and support file drop where relevant.
- **Loading states:** shape-matched skeletons, never circular spinners. Remote images reserve their final geometry, show explicit progress on canvas previews, decode from soft blur to sharp content, and expose an inline failure state.

## 5. Information Architecture & Layout

- `/auth/login` and `/auth/register`: asymmetric split authentication experience.
- `/projects`: project portal. Projects are primary; user-level assets and folders are available without entering a project.
- `/projects/:projectId/canvas`: project-only editing workspace. No global dashboard sections inside the canvas.
- Portal max width: 1480px, with a compact navigation rail and a flexible content area.
- Canvas layout: 64px project bar, 272px draggable library, flexible canvas, 320px inspector.
- Below 900px, portal becomes one column and the canvas uses temporary side panels. No horizontal page overflow.

## 6. Drag, Drop & Asset Behavior

- Every node library item is draggable and remains clickable for accessibility.
- Dragging over the canvas shows a large valid-drop frame and a short instruction.
- Dropping supported image, audio, or video files uploads them and creates asset-reference nodes at the pointer position.
- Existing assets are draggable from the asset tab into the canvas.
- Asset nodes show a real preview where possible and expose rename in the inspector.
- Assets are grouped by type and folder. Folder create, read, rename, and delete are available in the portal.
- Asset rename, move, preview, search, upload, and permanent delete are available from the same portal.

## 7. Motion & Interaction

- Use Motion with spring defaults close to stiffness 100 and damping 20.
- Route content enters with opacity and an 8-14px transform, communicating navigation hierarchy.
- Lists reveal in a short cascade only on first mount.
- Drag sources lift by transform and reduce opacity while dragging.
- Drop targets transition through opacity and transform only.
- Modal and inspector changes use state-transition motion, not decorative looping.
- All motion honors `prefers-reduced-motion`; no animation may block input.

## 8. Anti-Patterns

- No emoji, em-dash, decorative status dots, version labels, or fake technical metrics.
- No Inter, serif UI, pure black, neon glow, gradient headline, or custom cursor.
- No three equal cards, excessive nested borders, tiny 9px body copy, or generic admin sidebar.
- No fake screenshots, hand-drawn SVG icons, or placeholder media presented as real content.
- No global navigation clutter inside the project canvas.
- No static plus-only node library. Dragging must be a first-class interaction.
- No animated layout properties. Motion uses transform and opacity only.
