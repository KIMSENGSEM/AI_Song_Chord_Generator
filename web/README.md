# AI Song Chord Generator — web app

Upload a song, detect its chords, key and tempo, edit the result and export a printable chord sheet.

**Status: Phase 1 (foundation) done.** Sign-in, database schema and dashboard work end to end. Upload, analysis, sheets, image import, the Telegram bot and the PWA are not built yet: their pages say which phase delivers them. See [Roadmap](#roadmap).

## Stack

| Layer | Choice |
| --- | --- |
| App | Next.js 16 (App Router, Cache Components), React 19, TypeScript |
| UI | Tailwind CSS 4, shadcn/ui (`base-nova` style, built on Base UI primitives), lucide icons, Motion for small transitions |
| Auth | Auth.js v5: Google OAuth + Telegram Login (credentials provider with server-side HMAC check), JWT sessions |
| Data | PostgreSQL + Prisma 7 (`@prisma/adapter-pg` driver adapter) |
| Tests | Vitest |
| Planned | Redis queue (BullMQ) and a worker (Phase 2), S3-compatible object storage (Phase 2), Python chord-analysis service (Phase 3) |

## Getting started

Requirements: Node.js 22+ (24 recommended) and a PostgreSQL 15+ database.

```bash
npm install                 # also runs `prisma generate`
cp .env.example .env        # then fill it in (see below)
npm run db:deploy           # apply migrations
npm run dev                 # http://localhost:3000
```

No PostgreSQL installed? For local development, `npx prisma dev -d` starts a throwaway Postgres server and prints its `postgres://…` URL. Use that URL as `DATABASE_URL`.

### Environment

Everything is documented in [`.env.example`](.env.example). You need at least:

- `DATABASE_URL`
- `AUTH_SECRET`: generate one with `npx auth secret`
- One sign-in method:
  - **Google:** `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`. Add the redirect URI `{APP_URL}/api/auth/callback/google` to the OAuth client.
  - **Telegram:** `TELEGRAM_BOT_TOKEN` and `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` from @BotFather. Run `/setdomain` in @BotFather with your site's domain, or the login widget will not load. Telegram does not accept `localhost`: use a tunnel (for example `cloudflared`) or a deployed URL.

A sign-in button appears only when its variables are set.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js dev server, production build, production server |
| `npm run typecheck` | Generate route types, then `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm test` | Unit tests (Vitest) |
| `npm run db:migrate` | Create and apply a new migration in development |
| `npm run db:deploy` | Apply pending migrations (CI and production) |
| `npm run db:studio` | Prisma Studio |

## Project layout

```
prisma/
  schema.prisma              15 tables, see "Database"
  migrations/                SQL migrations (init adds CHECK constraints by hand)
src/
  auth.ts                    Auth.js config, getSession(), currentUserId()
  proxy.ts                   Optimistic redirect to /login (not the security boundary)
  app/
    page.tsx                 Landing page
    login/                   Google + Telegram sign-in
    (app)/layout.tsx         Signed-in shell; RequireSession is the authorization boundary
    (app)/dashboard/         Dashboard (real data, scoped to the user)
    (app)/profile/           Profile, linked sign-in methods, plan usage
    (app)/{upload,songs,…}/  Placeholders that name their delivery phase
    api/auth/[...nextauth]/  Auth.js route handler
  components/
    ui/                      shadcn/ui components (the only component library)
    app-shell/               Sidebar, mobile drawer, user menu
  lib/
    auth/telegram.ts         Telegram Login Widget + Mini App initData verification
    analysis/engine.ts       ChordAnalysisEngine contract (no mock engine)
    data/                    Server-only data access, always takes a userId
    db.ts, env.ts, logger.ts
```

## Database

| Table | Purpose |
| --- | --- |
| `users`, `user_accounts` | Users and their OAuth accounts (Auth.js adapter) |
| `telegram_users` | Telegram identity linked to a user; `chat_id` for bot messages |
| `subscriptions` | Plan and monthly analysis quota (FREE row created on sign-up) |
| `songs`, `song_uploads` | Songs and their uploaded audio (object-storage key and metadata, never the file) |
| `audio_analysis` | One run of the analysis engine: key, BPM, time signature, raw result |
| `detected_chords` | Every chord with start and end time, root, quality and confidence |
| `chord_progressions` | Section-level progressions (Intro, Verse, Chorus…) |
| `chord_sheets`, `chord_sheet_pages`, `chord_sheet_images` | Editable sheets, page layout, and original scanned images |
| `generated_pdfs` | Exported PDFs (object-storage key, kind, orientation, sheet version) |
| `processing_jobs` | Background job status: PENDING, UPLOADING, PROCESSING, COMPLETED, FAILED |
| `favorites` | A starred song **or** chord sheet (a CHECK constraint enforces exactly one) |

Every user-owned table has a `user_id` index, and every read in `src/lib/data` filters by the signed-in user's id. Songs and sheets are soft-deleted (`deleted_at`).

## API

Phase 1 has only the Auth.js endpoints:

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/auth/csrf` | CSRF token for sign-in forms |
| GET | `/api/auth/session` | Current session (JSON) or `null` |
| GET | `/api/auth/providers` | Configured providers |
| POST | `/api/auth/signin/google` | Start Google OAuth |
| GET | `/api/auth/callback/google` | Google OAuth callback |
| POST | `/api/auth/callback/telegram` | Form body: `csrfToken` plus the Telegram widget fields (`id`, `first_name`, `last_name?`, `username?`, `photo_url?`, `auth_date`, `hash`). The hash is checked with HMAC-SHA256, and `auth_date` must be under 24 h old. On failure it redirects to `/login?error=CredentialsSignin`. |
| POST | `/api/auth/signout` | End the session |

The REST API for songs, jobs, sheets and exports is designed in Phases 2–4 and will be documented here as each endpoint ships.

## Analysis engine

Ordinary Node.js code cannot recognize chords. The app depends on a separate engine through the `ChordAnalysisEngine` interface in `src/lib/analysis/engine.ts`. **No mock engine is included.** If `ANALYSIS_ENGINE_URL` is unset, analysis jobs fail with `EngineNotConfiguredError` rather than return invented chords. Phase 3 adds an HTTP adapter and a reference Python service (beat tracking, key detection, chord recognition).

## Security notes

- The authorization boundary is `RequireSession` in `src/app/(app)/layout.tsx`, plus a `userId` filter in every data function. `proxy.ts` only redirects early.
- Telegram payloads are checked on the server with a constant-time comparison and a freshness window. Unit tests cover tampering, the wrong bot token, expired and future dates, and malformed hashes.
- `callbackUrl` accepts only same-site relative paths (`src/lib/safe-redirect.ts`).
- The bucket must be private. Files will be served through short-lived signed URLs (Phase 2).
- Logs are JSON lines. Never log tokens or raw auth payloads.

## Roadmap

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Next.js, design system, PostgreSQL + Prisma, Google + Telegram auth, dashboard | **Done** |
| 2 | Audio upload (drag and drop, validation, preview, progress), object storage, Redis job queue and worker, live job status, My Songs, Favorites | Next |
| 3 | Analysis engine service and adapter: chords, key, BPM, time signature, sections | Planned |
| 4 | Chord editor, transposition, notation rendering (VexFlow / OSMD), PDF and PNG export | Planned |
| 5 | Image and scanned-PDF import, OCR and notation recognition, correction UI | Planned |
| 6 | Telegram bot, Mini App (uses `verifyTelegramInitData`) | Planned |
| 7 | PWA (manifest, service worker, offline library), rate limiting, performance and security testing | Planned |
