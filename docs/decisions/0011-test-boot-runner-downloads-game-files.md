# ADR 0011 — Test boots may download game files through a separate runner

| | |
| --- | --- |
| **Status** | `accepted` |
| **Date** | 2026-12-04 |
| **Deciders** | Project owner + Claude |
| **Related** | Narrows [ADR 0009](./0009-launcher-handoff-for-client-launch.md) and the "delegated to the launcher" row of [ADR 0010](./0010-built-in-scope-pack-safety.md) for test boots only; spec [`0029`](../../specs/0029-test-boot-before-keep/spec.md); [DOMAIN-KNOWLEDGE §10](../DOMAIN-KNOWLEDGE.md#10-headless-test-boots); Constitution P4/P6 |

---

## Context

ADR 0009 made the user's launcher (Prism, Modrinth App) the only path to a running client and
rejected bootstrapping Minecraft ourselves (Option C), naming a hosted runner (Phase 8) as the only
case that would revisit it. ADR 0010 lists "game download" as delegated to the launcher.

Spec `0029` needs to start a pack *before* a change is kept, on the user's computer, without a
window and without the user's account. The launchers do not offer that: Prism and the Modrinth
App start the game in a window, inside their own instance folders, with no mode to boot a copy
headless and report whether it reached a world. The 2026-12-04
spike showed that HeadlessMC (MIT) does exactly this, but it fetches the client, libraries and
assets itself (about 0.9 GB for 1.21.1) from Mojang and Fabric, which publish a hash for each
file; spec `0029` FR-11 requires those hashes to be checked
([DOMAIN-KNOWLEDGE §10](../DOMAIN-KNOWLEDGE.md#10-headless-test-boots)).

ADR 0009's reasons for rejecting Option C were: holding account credentials, rebuilding a launcher
(manifests, libraries, natives, assets, auth), and maintaining it. A test-boot runner touches none
of the account parts and none of that code is ours.

## Decision

We will let an **external, MIT-licensed runner (HeadlessMC), fetched on demand and pinned by
checksum**, download Minecraft and loader files **into the assistant's own cache, for test boots
only**, after the user has confirmed they own Minecraft Java Edition (spec `0029` FR-8). The
assistant itself still writes no client-bootstrap code, never signs in, never holds credentials,
never reads launcher folders, and never uses these files for play: playing stays with the launcher
exactly as ADR 0009 decides.

## Options considered

- **Option A — Runner downloads game files for test boots (chosen).** Proven in the spike; no
  account involved; no bootstrap code of ours. Costs about 1 GB per Minecraft version on the user's
  disk and depends on a release-candidate runner.
- **Option B — Reuse the files the user's launcher already downloaded.** No second download. Rejected:
  it means reading and depending on another program's private folder layout (fragile, and against
  spec `0029` FR-6), and a launched game there would write into the user's real setup.
- **Option C — No test boot; predictions only.** Keeps ADR 0009 untouched. Rejected: it gives up the
  only check that proves a pack starts, which is the product's promise (ADR 0010).
- **Option D — Hosted test runner (Phase 8).** No local download. Deferred: needs servers, and moves
  the user's mods and the Mojang files to our infrastructure, with its own licence questions.

## Consequences

- **Positive:** the "your pack never breaks" promise can be checked, not only predicted; ADR 0009's
  sign-in and play boundary is unchanged.
- **Negative / trade-offs:** about 1 GB of disk per Minecraft version; first boot about two minutes;
  dependence on HeadlessMC (all 3.x releases so far are release candidates); legal footing rests on
  the user's ownership confirmation, since offline mode cannot check ownership.
- **Follow-ups:** pin and re-verify the runner on each upgrade; revisit if Mojang's terms change for
  offline or headless clients, if a launcher gains a headless test mode, or when Phase 8 brings a
  hosted runner.

## Relationship to the constitution / vision

Serves [`VISION.md`](../VISION.md)'s crash-free promise. P4: no game file reaches the user's
instance, and consent is explicit. P6: MIT runner, Mojang files only for owners, no GPL code.
