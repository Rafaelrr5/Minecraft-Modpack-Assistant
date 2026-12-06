# Tasks 0027 — Machine Fit & Performance Tuning

| | |
| --- | --- |
| **Spec ID** | `0027` |
| **Status** | mirrors `spec.md` |
| **Plan** | [`plan.md`](./plan.md) |

---

## Task list

- [x] **T-0027-01 — Sources (closes gate P5).** DOMAIN-KNOWLEDGE §11 with [S30]–[S45]: reserve,
  launcher memory check, VRAM readout, preference format, log lines, tuning keys with versions, heavy
  features, Prism write-back. **Maps to:** P5, FR-2/3/4/5. **Done when:** every constant and key in
  code cites a section.
- [x] **T-0027-02 — Ports.** `core/ports/machine.ts`. **Maps to:** FR-1, FR-4, FR-6. **Done when:**
  typecheck passes; core imports no integration (architecture test).
- [x] **T-0027-03 — Core fit.** Budget, verdict, heavy features, GPU rules, routing state.
  **Maps to:** FR-1…FR-4, AC-1, AC-6. **Done when:** `core/fit/fit.test.ts` passes.
- [x] **T-0027-04 — Core tuning + session.** Data profiles, planner with parse-back, after-session
  comparison and baseline. **Maps to:** FR-5, FR-7, AC-3. **Done when:** tests pass.
- [x] **T-0027-05 — Adapters.** Machine probe, process probe, registry store (injectable key,
  HKCU\Software only), change record. **Maps to:** FR-1, FR-4, FR-6. **Done when:**
  `integration/machine/machine.test.ts` passes with fake runners.
- [x] **T-0027-06 — CLI.** `mpa fit [--instance|--loader/--mc/--mods|--xmx] [--java] [--json]`,
  `mpa fit --after-session`, `mpa tune [--gpu] [--apply]`, `mpa tune --undo-gpu`; help text.
  **Maps to:** FR-2…FR-8, AC-2…AC-5. **Done when:** `cli/commands/fit.test.ts` passes.
- [x] **T-0027-07 — Build cap.** `build` writes at most the machine budget. **Maps to:** FR-8.
  **Done when:** command test shows the cap.
- [x] **T-0027-08 — ADR 0012.** The one write outside an instance; indexes updated. **Maps to:** FR-4,
  FR-6. **Done when:** accepted, linked from spec, both ADR lists.
- [x] **T-0027-09 — Desktop.** Services, IPC contract + guard, preload, handlers, capability, Machine
  fit screen. **Maps to:** P8. **Done when:** service/guard tests pass, `desktop:typecheck` and
  `desktop:build` green.
- [x] **T-0027-10 — Desktop screenshot / smoke.** **Done when:** a screenshot of the Machine fit screen
  is captured.
  - Done 2026-12-06: `desktop:smoke` and `desktop:e2e` pass with the screen registered; a live check of a
    throwaway pack showed the verdict, the free-memory warning and the arithmetic. The graphics-card
    checkbox rendered on its own centred line inside the form grid (a CSS specificity bug shared by
    every inline checkbox in a form grid); fixed in `styles.css`.
- [x] **T-0027-11 — Live checks.** Read-only `mpa fit` on the development laptop; tune
  preview/apply/undo on a throwaway instance; registry round-trip on a throwaway key, then deleted.
  **Done when:** recorded in `evidencias/`.
- [x] **T-0027-12 — Real-session confirmation.** Apply `--gpu` for the real launcher Java, play once,
  run `mpa fit --after-session`. **Done when:** a real log shows the dedicated card.
  - Done 2026-12-06 (read-only): the owner's Prism Java already had the preference (set by hand
    before this feature), so nothing was written; its real session log shows the RTX and the check
    reports it — `evidencias/real-session-2026-12-06.md`.
- [x] **T-0027-13 — Docs sync.** Spec amendments + status, specs index, README, roadmap phase 4/6,
  implementation log, CLAUDE map. **Done when:** links resolve.

## Definition of done

- [x] All acceptance criteria demonstrated by tests; AC-2 as amended (next game log).
- [x] Constitution gates pass (P5 closed).
- [x] `npm run check` + desktop typecheck/build green.
- [x] Spec marked `done` — after T-0027-12.
