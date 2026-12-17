# Castle — frontend

A React + TypeScript single-page app for the Castle reporting portal, built with
[Rsbuild](https://rsbuild.dev/). It talks to the loco JSON API under `/api` and
is role-aware (managers, staff, clients see different actions).

## Stack

- **React 19** + **react-router-dom** (routing, and its data APIs: `loader`/`action` per route)
- **Rsbuild** (bundler) — `rsbuild.config.ts` proxies `/api` to the loco server on `127.0.0.1:5150` in dev
- **@uiw/react-md-editor** — markdown editor + renderer for the long fields and comments
- **mermaid** — diagram rendering for ```mermaid fenced code blocks (lazy-loaded)
- **TypeScript** (type-checked with `npx tsc --noEmit`)
- **Biome** (`npm run lint`)
- **Tests** (`npm test`, Node's own runner): what of a text is handed on to
  mermaid and to the highlighter. mermaid itself is asked what it read.

## Notable components (`src/components/`)

- `MarkdownField` — the editor, with drag-and-drop / paste image upload (`POST /api/uploads`); a text its preview cannot show is kept in a plain field
- `FindingFields` — the finding form fields, shared by the new-finding and edit forms
- `Markdown` — read-only renderer (GFM + mermaid via a custom `code` component); an image is shown only when it is an upload, and a text that cannot be shown takes only itself off the page
- `Mermaid` — renders one diagram (lazy-imports mermaid, initializes once)
- `diagramText` — which diagrams are drawn: one that carries settings or a node's data of its own is not
- `lineMarks` — what is read behind a code block's language: a short list of lines to mark
- `PieChart` — inline-SVG pie for the type/severity breakdowns
- `TypeInput` — one-line type field with a datalist of the project's existing types
- `ActionError` — what a save or a comment said when it failed; when the session has ended, the way back in, with what was typed still on the page

Pages are route `lazy` modules, so the heavy editor/mermaid chunks (and each
page's own data loading) only download when you open them.

## Layout

```
src/
  index.tsx              entry: resolves the auth mode, then mounts the router
  index.css              styles (dark theme)
  api/
    types.ts             TS types mirroring the API responses
    client.ts            fetch wrapper (attaches the JWT) + typed endpoints
  auth/session.ts        auth mode + logo, token storage, sign-in and sign-out, the root loader, what a failed action answers
  App.tsx                route tree, header, error element
  pages/                 each exports Component + loader/action
    LoginPage.tsx  RegisterPage.tsx   (jwt mode only)
    ProjectsPage.tsx        list + (manager) create
    ProjectDetailPage.tsx   members + findings + (manager) onboard, change, remove + (staff) new finding
    FindingDetailPage.tsx   the four report sections + (staff) publish + comments
    PeoplePage.tsx          (manager) everyone with an account, their role and projects
```

## Develop

```sh
npm install
npm run dev          # rsbuild dev server (HMR), proxies /api -> loco:5150
```

Run the API alongside it from the repo root: `cargo run -- start`.
Then open the dev server URL and sign in.

## Build for production

```sh
npm run build        # -> frontend/dist
```

`config/production.yaml` serves `frontend/dist` at `/` (with an `index.html`
fallback so client routes like `/projects/1` resolve to the SPA), so in
production loco serves both the API and the app from one process.
