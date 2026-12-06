# Architecture Decision Records (ADRs)

This folder = project's **durable memory of *why***. Each ADR capture one significant decision — context, options weighed, choice, consequences — so future contributors (human or agent) understand *why* project is way it is, and decisions revisited **deliberately** not drift silently.

Middle layer of project's three-layer memory:

1. **[`CLAUDE.md`](../../CLAUDE.md)** — *working memory*: compact, always-loaded list of confirmed decisions and key facts.
2. **ADRs (this folder)** — *the why*: rationale behind each decision.
3. **[`DOMAIN-KNOWLEDGE.md`](../DOMAIN-KNOWLEDGE.md)** — *the findings*: source-cited technical reference.

## How we use ADRs

- One decision per file, named `NNNN-kebab-title.md`, numbered in decision order.
- Use [`../../templates/adr-template.md`](../../templates/adr-template.md).
- ADRs **append-only in spirit**: not rewrite past decision — add new ADR that *supersedes* it, update old one's status. Preserve history of thinking.
- Significant decisions: change constitution, adopt/drop major dependency or provider, change core format, or anything surprise new contributor.

## Index

| ADR | Title | Status |
| --- | --- | --- |
| [0001](./0001-spec-driven-development.md) | Adopt Spec-Driven Development (SDD) | accepted |
| [0002](./0002-tech-stack-typescript-node.md) | Use TypeScript / Node.js as the single stack | accepted |
| [0003](./0003-cli-first-form-factor.md) | CLI-first form factor for the MVP | accepted |
| [0004](./0004-modrinth-first-data-source.md) | Modrinth as the first mod-catalog data source | accepted |
| [0005](./0005-packwiz-and-mrpack-pack-format.md) | packwiz (dev) + `.mrpack` (export) as pack formats | accepted |
| [0006](./0006-native-packwiz-io.md) | Native (in-process) packwiz I/O, no CLI shell-out | accepted |
| [0007](./0007-local-launch-adapter.md) | Local launch via a `GameLauncher` port; full client bootstrap deferred to Phase 8 | accepted |
| [0008](./0008-desktop-app-electron.md) | Desktop app (Electron) as a second form factor (amends ADR 0003) | accepted |
| [0009](./0009-launcher-handoff-for-client-launch.md) | Launcher handoff (Prism / Modrinth App) is the real client-launch path (completes ADR 0007) | accepted |
| [0010](./0010-built-in-scope-pack-safety.md) | Built-in scope: only what keeps a pack safe ships inside; the rest is delegated or fetched on demand | accepted |
| [0011](./0011-test-boot-runner-downloads-game-files.md) | Test boots may download game files through a separate MIT runner (narrows ADR 0009 for test boots only) | accepted |
| [0012](./0012-gpu-preference-write-outside-instance.md) | The per-program graphics-card preference is the one write outside a game instance: own port, previous value recorded, exact undo, confirmed only by the next game log (narrows the InstanceFs-only rule for spec 0027) | accepted |
| [0013](./0013-sign-in-cli-as-language-model.md) | The user's own Claude Code / Codex sign-in may serve as the language model: the vendor CLI runs per turn as a tool-less, sandboxed model, never as an agent (spec 0031) | accepted |
