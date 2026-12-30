# AGENTS.md — openGym fork: camera tracking + machine metrics

This is a personal fork of [openGym](https://github.com/DuarteSantos8/openGym)
(AGPL-3.0) adding camera-based exercise tracking, live machine metrics
(Echelon EX-series bike, Concept2 PM5 rower), and a YouTube video layer for
cardio sessions.

The canonical plan, phase breakdown, and acceptance criteria live in
**FORK_PLAN.md** at the repo root. Read it before starting any task.

## Repository conventions

- Upstream openGym's own guidance takes precedence for style and structure:
  see `CLAUDE.md` and `CONTRIBUTING.md` at the repo root.
- `frontend/` — React 19 + Vite (React Router, Zustand). Training logic lives
  in pure functions under `frontend/src/lib/` with tests beside them.
- `api/` — plain `node:http` with three dependencies; JSON storage under
  `./data`.
- Keep the diff against upstream minimal and module-gated so rebases stay easy.
- Never touch the Gym Visual exercise media licensing (non-commercial forks may
  keep the media unmodified with notice).

## Development commands

```bash
# Full stack (prebuilt images) — http://localhost:8080
docker compose up -d

# Frontend dev server (from frontend/)
npm install
npm run dev
npm test                      # frontend test suite

# API and MCP suites run in CI (.github/workflows/test.yml); see CONTRIBUTING.md
```

## Rules for agents

1. **Modules**: new functionality lands as an openGym module via the documented
   path — `frontend/src/lib/modules.js` (MODULES + presets), `modules-copy.js`
   + locale files, `MODULE_KW` search words, gated by `isOn(S, id)` in views.
   Module off = zero behaviour change.
2. **Pure cores**: counting, angle math, BLE decoding, and video-sync logic are
   plain TypeScript with no DOM / MediaPipe / Bluetooth imports, unit-tested
   with fixtures or synthetic sequences. Browser glue lives in separate modules.
3. **Tests**: every task ships tests; frontend/api/mcp suites must stay green.
4. **Branches**: one feature branch per task, `phase<N>/task-<n>-<slug>`; small
   commits with clear messages; the verifier signs off before merge to `main`.
5. **Licences**: MediaPipe (Apache 2.0); just-believe-fitness decoder (MIT —
   attribute); pm5-base (verify licence before vendoring). YouTube: official
   IFrame embeds only.
6. **Privacy**: camera frames never leave the device; no telemetry; secrets and
   `.env` are never committed.
7. **Locale packs**: a new module's title and desc go into all 29 files under
   `frontend/src/locales/` (flat `"English": "translation"` entries). The
   translation test requires every searchable Settings title in every pack, and
   `check-locales` enforces key sync. pt-BR strings go through `PT_BR_OVERRIDES`
   per that file's fingerprint test — never break the inheritance fingerprint.
   Register (formal/informal) must match the neighbours inside each pack: the
   ru/uk modules blocks are informal ты, fa/lt are formal.

## Agent roles (dev-workflow)

- **Orchestrator**: breaks phases into tasks with acceptance criteria, assigns,
  tracks status, merges signed-off work.
- **Developer**: implements on feature branches — code + tests + docs, small
  commits.
- **Verifier**: reviews diffs against FORK_PLAN.md acceptance criteria, test
  coverage, and the conventions above; approves or sends back with specific
  feedback.