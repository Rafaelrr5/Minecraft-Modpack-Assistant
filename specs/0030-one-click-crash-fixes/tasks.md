# Tasks 0030 — One-Click Crash Fixes

- [x] **T-0030-01** Spec, plan, tasks; index row in `specs/README.md`.
- [x] **T-0030-02** Core `crash-fixes/`: match, plan (FR-1..9), request (FR-10, FR-11, FR-15),
  render; fake-catalog tests per AC.
- [x] **T-0030-03** CLI: `diagnose --fix [n|n,m|all] [--apply]` with test-boot flags, JSON; `main.ts`
  parsing; help; real-file tests (AC-9..13, AC-15).
- [x] **T-0030-04** Desktop: service, IPC contract + guard + preload + handler, Diagnose screen fix
  panel; service and guard tests.
- [x] **T-0030-05** DOMAIN-KNOWLEDGE §6.4 (sourced removal warning); README, CLAUDE.md map, roadmap,
  implementation log.
- [x] **T-0030-06** Gates (`npm run check`, desktop typecheck/build), gitleaks, semgrep; live dry-run
  evidence ([`evidencias/live-dry-run-2026-12-06.md`](./evidencias/live-dry-run-2026-12-06.md)).
- [x] **T-0030-07** Live: AC-16 (an applied fix passes a real test boot, then undo) and AC-17 (desktop
  e2e / screenshots of Fix this → confirm → result). Then status `done`.
  - Done 2026-12-06: `evidencias/live-run-2026-12-06.md`; the 0027 memory cap is wired into the
    memory fix (`diagnose --fix` reads this PC's budget), with a test that fails without it.
