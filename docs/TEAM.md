# Build team charter — AI Song Chord Generator

Read `CLAUDE.md` (project root) and `web/README.md` first. Phase 1 (auth, schema, dashboard) is done and tested.
Next.js here is **16.5** with Cache Components on: read `web/node_modules/next/dist/docs/` before using a Next API.
Lessons already learned in Phase 1:
- Read the session in Server Components with `getSession()` from `@/auth` (it calls `io()` first), inside a `<Suspense>` boundary. Route handlers / server actions use `currentUserId()` or `auth()`.
- Request data (cookies, searchParams, DB reads) must sit inside `<Suspense>` or the build fails.
- UI components: `@/components/ui/*` are shadcn **base-nova** (Base UI). Use the `render` prop, not `asChild`. Add new shadcn components with `npx shadcn@latest add <name>` only if missing.
- Prisma 7: client import is `@/generated/prisma/client`, enums `@/generated/prisma/enums`; DB access via `db()` from `@/lib/db`.
- Never commit. Never edit `prisma/schema.prisma` or migrations — if you need a schema change, stop and report it to the lead.
- No new npm dependencies without a strong reason — everything planned is already installed (aws-sdk s3, bullmq, ioredis, vexflow, pdfkit, svg-to-pdfkit, jsdom, tesseract.js, pdfjs-dist, @napi-rs/canvas, grammy, gsap, motion, tsx). If you must add one, say so in your report.

## Shared contracts (lead-owned — do not change without reporting)
| File | What |
| --- | --- |
| `web/src/lib/storage/types.ts` | `ObjectStorage` interface + `storageKeys` layout |
| `web/src/lib/queue/types.ts` | `JobPayloads`, `JobResults`, `JobHandler`, `PermanentJobError` |
| `web/src/lib/sheet/model.ts` | `SheetDocument` zod schema — the editable chord sheet stored in `chord_sheets.content` |
| `web/src/lib/analysis/engine.ts` | `ChordAnalysisEngine`, `AnalysisResult` |
| `docs/contracts/engine-api.md` | HTTP API between Node and the analysis engine |
| `web/src/worker/handlers/index.ts` | handler registry |

## Platform APIs every team may import (implemented by Platform)
- `getStorage(): ObjectStorage` from `@/lib/storage`
- `enqueueJob<T extends JobType>(userId, type: T, payload: JobPayloads[T], opts?: EnqueueOptions): Promise<{ jobId: string }>` from `@/lib/queue`
- `rateLimit(key: string, limit: number, windowSec: number): Promise<{ ok: boolean; retryAfterSec: number }>` from `@/lib/rate-limit`
- `apiError(status, code, message)` / `withApi(handler)` helpers from `@/lib/api` — JSON errors shaped `{ "error": { "code", "message" } }`
- Live job status: `GET /api/jobs/:id` and SSE `GET /api/jobs/stream?ids=…`, client hook `useJobStatus(jobIds)` from `@/hooks/use-job-status`

## Ownership
| Team | Owns |
| --- | --- |
| **Analysis** | `engine/` (Python service), `web/src/lib/analysis/http-engine.ts`, `web/src/lib/analysis/to-sheet.ts` (AnalysisResult → SheetDocument), `web/src/worker/handlers/audio-analysis.ts`, analysis results UI component `web/src/components/analysis/*` |
| **Platform** | `web/src/lib/storage/index.ts` + drivers, `web/src/lib/queue/index.ts` + drivers, `web/src/worker/index.ts` (runtime), `web/src/lib/rate-limit.ts`, `web/src/lib/api.ts`, `web/src/hooks/use-job-status.ts`, `/api/uploads`, `/api/songs`, `/api/jobs`, `/api/files` (local signed files), `/api/favorites`; pages `/upload`, `/songs`, `/songs/[id]`, `/favorites`; dashboard live status |
| **Sheets** | `web/src/lib/sheet/*` except `model.ts` (chords parsing, transposition, layout, notation, pdf, png), `web/src/worker/handlers/export.ts`, `/api/sheets/**`, `/api/exports/**`; pages `/sheets`, `/sheets/[id]` (editor + preview), `/sheets/[id]/print` |
| **Import** | `web/src/lib/ocr/*`, `web/src/worker/handlers/image-ocr.ts`, `/api/imports/**`; page `/import` and the import review/correction UI |
| **Channels** | Telegram bot (`web/src/lib/telegram/*`, `/api/telegram/**`), Mini App (`/tg/**`), PWA (`app/manifest.ts`, `public/sw.js`, icons, install prompt, offline page), `/settings` |

## Local infrastructure (nothing is installed system-wide)
- Postgres: `npx prisma dev -n <your-team>-db -d` then `npx prisma dev ls` for the port; `DATABASE_URL=postgres://postgres:postgres@localhost:<port>/template1?sslmode=disable`; `npx prisma migrate deploy`. Remove it when done (`npx prisma dev stop/rm <name>`). Do not `migrate reset`.
- Redis: not available here. The Postgres queue driver is the local default.
- Python: `engine/.venv` already has numpy, scipy, librosa, soundfile, imageio-ffmpeg (bundled ffmpeg), fastapi, uvicorn, httpx, pytest.
- Dev server ports: Analysis 3201, Platform 3202, Sheets 3203, Import 3204, Channels 3205. Engine 8001. Stop every process you start.

## Definition of done (per CLAUDE.md)
`npm run typecheck`, `npm run lint`, `npm test` pass for your files; new logic has unit tests; you exercised the feature for real (not only compiled). Report: what works, what you verified and how, what is NOT done, risks. No fake data and no mock results presented as real.
