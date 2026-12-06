# Tasks 0029 — Test Boot Before a Change Is Kept

- [x] **T-0029-01** Accept ADR 0011; spec status `in-progress`; plan and tasks.
- [x] **T-0029-02** Port `TestBootRunner` + `TestBootSettingsStore`; `ChangeTestResult` on
  `ApplyOptions` and `ChangeEntry`.
- [x] **T-0029-03** Core gate, rules, untestable-mods data, render; fake-runner tests.
- [x] **T-0029-04** `0010` wrong-Minecraft-version category + fixture (red on old code).
- [x] **T-0029-05** History: store, parse and show the test result; old entries still undo.
- [x] **T-0029-06** CLI: gate in `build` (description + jars), `install`, `kubejs`; flags;
  `mpa testboot`; help; `launchable` note.
- [x] **T-0029-07** HeadlessMC adapter (pins, verification, test area, isolation, limits, lock,
  evidence) + unit tests.
- [x] **T-0029-08** Desktop parity: services, IPC + guard, Test boot screen, controls and results.
- [x] **T-0029-09** Live evidence on Windows (AC-1, 2, 5, 8, 9, 10, 17, 18) in `evidencias/`.
- [x] **T-0029-10** Gates, security scans, docs sync (README, roadmap, implementation log), status
  `done`.
- [x] **T-0029-11** *(Amendment 2026-12-06)* "Cannot be tested right now" refuses instead of keeping
  untested: gate split + bounded low-memory re-check, render line, every caller (`build`,
  `install`, `kubejs`, `diagnose --fix`) and the desktop buttons (Build, Install, KubeJS, Fix this);
  AC-26..AC-29 tests (red on old code), help/README/implementation log, live evidence
  (`evidencias/live-run-2026-12-06-not-right-now.md`).
