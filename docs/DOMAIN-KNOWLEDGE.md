# Domain Knowledge Base

> The **single technical reference** for the project. Specs and plans cite *this* document
> instead of re-researching the ecosystem. Per
> [Constitution Principle 5](../memory/constitution.md#principle-5--sourced--version-pinned-domain-knowledge),
> every factual claim here should be **source-cited** and **version-aware**.
>
> **Maintenance:** fact change upstream (new loader version scheme, API
> change, new format) → update here first, note date, let dependent specs
> follow. No source = *unverified* until confirmed.
>
> **Last reviewed:** 2026-06-03 (§11 and §12 added 2026-12-06). Minecraft + ecosystem move fast; re-verify
> version-specific claims before trusting them in code.

---

## How to read this document

Each section self-contained topic. Claims that drive product behavior (e.g. the
Java-version-by-MC-version mapping, RAM heuristics) called out — downstream
features depend on them. Sources listed per section as `[S#]`, collected in
**Sources** at end.

---

## 1. Mod loaders

A *loader* = framework that lets mods run on Minecraft. Mod built for one
loader does **not** run on another without bridge. Major loaders today:

| Loader | Niche | Notes |
| --- | --- | --- |
| **NeoForge** | Tech / "kitchen-sink", successor to Forge | Community-governed Forge fork, now de-facto large-pack loader for MC 1.20.2+; metadata in `neoforge.mods.toml` (newer) or `mods.toml`. [S1] |
| **Forge** | Legacy tech / large packs | Long-standing loader; many older packs and mods target it. NeoForge diverged in 2023. [S1][S2] |
| **Fabric** | Lightweight / performance | Minimal loader; pairs with the **Fabric API** library most Fabric mods need. Metadata in `fabric.mod.json`. [S3] |
| **Quilt** | Fabric-compatible fork | Aims for compat with most Fabric mods; adds own hooks. Metadata `quilt.mod.json` (also reads `fabric.mod.json`). [S4] |

**Implemented minimum Minecraft version (load-bearing for the loader×version check).**
The assistant supports **NeoForge on Minecraft 1.20.2 and newer** in its current domain
rule; an older target such as "NeoForge 1.19" is a *deterministic* Discovery dead-end
(spec `0001`). This support floor must not be read as proof that no historical NeoForge
build exists for any earlier Minecraft version. Forge, Fabric, and Quilt span wide ranges
we do **not** bound here without a source — the current family check treats those as
unbounded; automatic loader resolution still requires eligible official metadata. [S1][S2]

**Bridging.** **Sinytra Connector** lets many **Fabric** mods run on **NeoForge** (not
universal guarantee, version-sensitive). Matters for orchestration: a
"NeoForge pack" can sometimes include a Fabric-only mod via Connector, but
treat as a special, validated case, not a default. [S5]

**Versioning cadence.** Mojang's release cadence in the 1.20.x/1.21.x era moved toward
**quarterly "drop" updates** — changes how often loaders/mods must be re-targeted, why
version-pinning matters. Re-verify current cadence before encoding assumptions. [S6]

> **Product implication.** Loader + Minecraft version = **primary compatibility key**
> for every mod in a pack. Resolution (Phase 2) and conflict pre-flight (Phase 3) start
> here.

---

### 1.5 Loader-build resolution and pinning

**Implementation review: 2026-09-09 (spec `0006` FR-8–FR-10).** Discovery can carry the
exact `recommended` selection sentinel; it is not a resolved loader build. Orchestration
replaces it through the injected `LoaderVersionProvider` before pinning `PackState`.
The core performs no network I/O and has no hardcoded loader-build default.

The official adapter uses these endpoints and shapes (local live captures are inspection
artifacts, **not** synthetic test fixtures or committed production defaults):

| Family | Official metadata | Selection implemented |
| --- | --- | --- |
| Fabric | [`/v2/versions/loader/{game}`](https://meta.fabricmc.net/v2/versions/loader/1.21.1) | Require matching `intermediary.version`; read `loader.version` and optional `loader.stable`, then choose the newest eligible stable numeric version. |
| Quilt | [`/v3/versions/loader/{game}`](https://meta.quiltmc.org/v3/versions/loader/1.21.1) | Require matching `hashed.version`; read `loader.version` and optional `loader.stable`, then choose the newest eligible stable numeric version. |
| NeoForge | [Maven release inventory](https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge) | Read `versions[]`, restrict to the target Minecraft line, then choose the newest stable concrete version; do not trust inventory ordering. |
| Forge | [Promotions JSON](https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json) | Read `promos["{game}-recommended"]`, falling back to `"{game}-latest"` only if its value is concrete and stable. A promotion key is not the pinned value. |

The local capture `tmp/fabric-live.json` shows `loader.stable: true` and
`intermediary.version: "1.21.1"`; `tmp/quilt-live.json` shows `hashed.version: "1.21.1"`,
a loader entry without `stable`, and a `-beta.9` suffix. These observations justify checking
target metadata and suffixes, **not** selecting the first entry or assuming every feed
provides a stability boolean. Automatic resolution excludes `stable: false` and any
hyphenated prerelease suffix; when the boolean is absent the suffix determines eligibility.
There is **no automatic prerelease fallback**. Empty/malformed/wrong-target metadata or a
failed lookup yields no pin and actionable guidance, never a guessed version.

**NeoForge version mapping.** The [official versioning guide](https://docs.neoforged.net/docs/gettingstarted/versioning)
states that, for Minecraft's `1.x` era, NeoForge's major/minor correspond to Minecraft's
minor/patch and its final component is the loader build: Minecraft `1.20.2` → NeoForge
`20.2.<build>`, `1.21.1` → `21.1.<build>`, and an omitted Minecraft patch (`1.21`) is
normalized to zero (`21.0.<build>`). The implemented adapter deliberately covers only
`1.20.2+` within `1.20.x`, and `1.21.x`; it returns no inferred prefix for other lines,
snapshots or prereleases. This is an implementation support boundary, not a claim that no
other historical or future builds exist. The same official guide documents a different
scheme for Minecraft `26.1+`; that scheme is **not implemented** here.

**Explicit pins and legacy state.** `--loader-version <build>` supplies the source/current
pin to orchestration-backed CLI commands. Migration resolves the new target independently,
or accepts `--to-loader-version <build>`; it never copies the source pin into the target.
Concrete caller pins are preserved verbatim after **syntactic** validation, including
explicit prerelease/build suffixes. This does **not** verify catalog existence or
Minecraft/loader compatibility. Pin validation rejects aliases (`recommended`, `latest`,
`stable`), empty/padded tokens, ranges, wildcards and other malformed tokens. The Discovery
sentinel is resolved only at the resolution boundary; legacy sentinels in packwiz input or
`PackState` are rejected at build/packwiz/export/release boundaries, never silently
re-resolved by a serializer. Re-resolve a brief or supply a separately verified concrete
build before retrying. Offline fixtures use explicitly synthetic pins or injected metadata;
these are not supported-version recommendations.

---

## 2. Java version by Minecraft version

Minecraft bundles/needs a specific **Java (JRE) major version**. Wrong Java = common
*predictable* crash class — exactly what the assistant should prevent
(see [VISION: "one step ahead"](./VISION.md#what-one-step-ahead-means)) and what feeds the
**System Requirements Prediction** feature (spec `0002`).

| Minecraft version range | Required Java (major) |
| --- | --- |
| ≤ 1.16.5 | Java 8 |
| 1.17 – 1.17.1 | Java 16 |
| 1.18 – 1.20.4 | Java 17 |
| 1.20.5 – 1.21.x | Java 21 |

Jump points tied to Mojang raising the bundled runtime (Java 17 at 1.18, Java 21
at 1.20.5). [S7] **This table load-bearing for spec `0002` (deterministic Java-version
rule); keep it current and pinned.** Always confirm the exact boundary for a specific
version before encoding it.

---

## 3. Mod-catalog APIs

Assistant reads mod metadata (versions, dependencies, files, hashes) from catalog
APIs through a **provider-agnostic abstraction**
([Constitution P6](../memory/constitution.md#principle-6--provider-agnostic--licensing-aware)).

### 3.1 Modrinth (first adapter — see [ADR 0004](./decisions/0004-modrinth-first-data-source.md))

- **Base:** `https://api.modrinth.com/v2` (Labrinth API, v2). [S8]
- **Key endpoints:** project search with **facets** (filter by loader, MC version,
  categories, project type); get project; list project **versions**; get version (carries
  **dependencies**, files with hashes, supported loaders & game versions, plus
  **`date_published`** and a **`changelog`**); **version file by hash** lookup
  (`/version_file/{hash}`, sha1/sha512) to identify local jars. [S8]
  - The version feed + `date_published` (newest-first ordering) + `changelog` + hash lookup
    are what **update tracking** (spec `0013`) and **version migration** (spec `0014`) run on:
    map an installed jar to its catalog version, find the newest compatible one, show what
    changed, and re-check a new Minecraft/loader target.
  - Each version carries **`version_type`**, the author's release channel: `release` | `beta` |
    `alpha` (<https://docs.modrinth.com/api/operations/getversion/>). Resolution pins the newest
    compatible `release` and falls back to pre-releases only when none exists (spec `0006`
    FR-11); the version list itself is not filtered by channel. [S8]
- **Project-level side metadata:** a v2 **project** (not a version) carries **`client_side`**
  and **`server_side`**, each one of `required` | `optional` | `unsupported` | `unknown`. Side
  from these legacy fields is therefore a *project* attribute; this adapter obtains it from the
  owning project rather than inventing it from the version's loader or categories. [S8]
  - **Conservative reading** (what this assistant does): a side is **supported** when its field
    is `required` **or** `optional`; **not supported** only when it is explicitly `unsupported`;
    `unknown`, absent, or an unrecognized value is **indeterminate**.
    → `both` only when **both** sides are supported; `client` only when the client side is
    supported **and** the server side is explicitly `unsupported`; `server` the inverse;
    **everything else is `unknown`** — including one-sided evidence (`required`/`unknown`) and
    the contradictory `unsupported`/`unsupported`. An **`unknown` side never implies
    compatibility**, and is never widened to `both`
    ([Constitution P5](../memory/constitution.md#principle-5--sourced--version-pinned-domain-knowledge)).
  - **Scope caveat.** Current Modrinth docs (<https://docs.modrinth.com/api/operations/getproject/>)
    additionally expose newer **`environment` arrays** and recommend the *version*-level
    environment; `client_side`/`server_side` remain documented **legacy (deprecated)** fields
    with the values above. This adapter targets **v2** and reads only those legacy fields —
    anything expressible solely in the newer shape resolves to **`unknown`** rather than being
    guessed. No support for the new semantics is claimed. [S8]
  - Public source cross-check: <https://api.modrinth.com/v2/project/sodium> returned
    `id: AANobbMI`, `client_side: required`, `server_side: unsupported`, and
    `environment: [client_only]`. The offline `project.json` fixture is a schema-authored subset,
    not a full recorded version response. No inference from the slug is used.
  - `Side` describes supported installation targets, not mandatory network presence. A selected
    pack entry on a supported target is exported as required; legacy `optional` is not retained
    as a separate pack-selection option. Unknown support is never treated as optional support.
  - Unknown-side resource costs are included conservatively with low confidence and an explicit
    compatibility disclaimer; unknown is neither zero cost nor confirmed support.
- **Rate limit:** **300 requests/minute**; a descriptive **`User-Agent`** is **required**
  (Modrinth wants a contact/project identifier). Over limit returns `429`. [S8][S9]
  - Side metadata costs **one extra project request** per version listing / hash lookup. A
    failed or absent project lookup **degrades to `unknown`** (with a warning) and must never
    hide an otherwise valid version — and a `404` on the **project** must never be mistaken for
    a **hash miss**.
- **Licensing posture:** open, documented, commercial-friendly — why it's the
  first data source. [S8]

### 3.2 CurseForge (later phase)

- **Base:** `https://api.curseforge.com`. Needs an **API key** sent as the
  **`x-api-key`** header; key issuance needs **approval**, and **commercial use may
  need a separate license/agreement**. [S10]
- Mod files may set flags affecting whether third parties can distribute/download them
  programmatically; must be respected. [S10]

> **Product implication.** Key/approval/licensing friction → CurseForge deferred
> to a later phase (Phase 7+/8) behind the same provider interface; Modrinth
> carries the MVP. [ADR 0004]

---

## 4. Mod metadata & dependency declarations

Dependencies + incompatibilities declared **inside the mod jar's metadata**. Parsing
these = how the assistant resolves dependencies and detects conflicts *statically*,
before launch.

### 4.1 Fabric / Quilt — `fabric.mod.json`

JSON manifest at the jar root. Relevant fields: `id` (the **modId**), `version`,
`depends`, `recommends`, `suggests`, `conflicts`, `breaks`, and `provides`. Values map a
modId to a version range. [S3]

- `depends` → hard requirement (missing ⇒ won't load).
- `recommends` / `suggests` → soft.
- `conflicts` → should not load together (warn).
- `breaks` → **must not** load together (hard incompatibility).

Quilt's `quilt.mod.json` expresses similar relationships, interoperates with Fabric
metadata. [S4]

### 4.2 Forge / NeoForge — `mods.toml` / `neoforge.mods.toml`

TOML manifest under `META-INF/`. Mods declared in `[[mods]]` (with `modId`,
`version`, …); relationships in `[[dependencies.<modId>]]` blocks. Relevant fields: [S11]

- `modId` — the dependency's id.
- `type` / `mandatory` — `required`, `optional`, `incompatible`, `discouraged` (exact
  spelling differs between older boolean `mandatory` and newer `type` field — verify
  per loader version). [S11]
- `versionRange` — Maven-style version range (e.g. `[1.20.1,1.21)`).
- `side` — `CLIENT`, `SERVER`, or `BOTH`.
- `ordering` — `BEFORE` / `AFTER` / `NONE` (load order, not a hard dependency).

#### Maven version-range semantics (load-bearing — feeds the `version-mismatch` check, spec 0007)

Both loaders express dependency bounds as **Maven version ranges**: `[` / `]` =
inclusive bound, `(` / `)` = exclusive bound; missing side = unbounded (`[1.20,)` = "1.20 or
newer"); a bare `1.20` = a **soft minimum** (`>= 1.20`), not an exact pin; `[1.20]` = exactly
`1.20`. Comparison segment-by-segment numeric, ignoring semver build metadata (`0.5.8+1.20.1`
≈ `0.5.8`). Assistant parses these deterministically; when a range can't parse, **skips
the check rather than over-claiming a conflict** (Constitution P5). [S11] (`src/core/domain/version-range.ts`.)

### 4.3 Conflict categories (taxonomy)

Conflict engine (Phase 3) classifies problems into these categories — taxonomy
shared by specs that touch conflicts:

1. **Duplicate `modId`** — two jars declare the same id; only one can load.
2. **Registry conflict** — two mods register the same block/item/registry id.
3. **Mixin conflict** — two mods inject into the same target in incompatible ways
   (surfaces as a mixin apply failure at runtime).
4. **Version mismatch** — a dependency present but outside the required `versionRange`,
   or a mod targets a different MC/loader version.
5. **Declared incompatibility** — `breaks`/`conflicts` (Fabric) or
   `incompatible`/`discouraged` (Forge/NeoForge).
6. **Client/server-side mismatch** — a client-only mod required on a server (or vice
   versa) per the `side`/`environment` field.
   - An **undetermined** side (§3.1: catalog said `unknown`, or metadata was absent/malformed)
     is **not** a mismatch and **not** a clean bill of health. It is reported as its own
     *suspected* side warning stating that compatibility **cannot be determined** and pointing
     at the mod's metadata — never silently treated as "runs everywhere".

> **Product implication.** Categories 1, 4, 5, 6 detectable **statically** from
> metadata (strongest "one step ahead" wins). Categories 2 and 3 often need heuristics or
> a launch to confirm; treat as *suspected* until validated.

---

## 5. Keybindings

Minecraft stores key assignments in `options.txt` (lines like `key_key.jump:key.keyboard.space`).
Mods register their own keybinds (Fabric via `KeyBindingHelper`, Forge/NeoForge via key
mapping registration), and **default bindings frequently collide** (e.g. multiple mods
defaulting to `R`, `G`, `V`, or `K`). Collisions silent in-game until the user notices
two actions on one key. [S12]

> **Product implication.** Keybinding-collision detection (Phase 3) cross-references the
> default binds declared by the chosen mods against each other and against `options.txt`,
> then proposes a non-conflicting remap — a concrete "one step ahead" feature.

---

## 6. Crash & log diagnosis

### 6.1 Where the evidence lives

- `crash-reports/crash-*.txt` — generated on a hard crash; includes the description, stack
  trace, and a "system details" block (MC version, loader, mod list, Java, memory). [S13]
- `logs/latest.log` — the rolling current log; `logs/debug.log` — more verbose. Earlier
  runs gzip-archived as `logs/<date>-<n>.log.gz`. [S13]

### 6.2 Crash categories (taxonomy)

Diagnosis engine (Phase 4) classifies a crash into at least:

1. **Missing dependency** — "requires X which is missing" / unmet dependency screens.
2. **Mixin apply failure** — `Mixin apply failed` / `Mixin transformation … failed`.
3. **Out of memory (OOM)** — `java.lang.OutOfMemoryError: Java heap space`.
4. **Wrong Java version** — `UnsupportedClassVersionError` (class compiled for a newer
   Java than the running JRE).
5. **Invalid side** — a client-only class loaded on a server (`NoClassDefFoundError` for a
   client class, or an explicit side check).
6. **Generic mod exception** — falls back to the offending mod id from the trace.
7. **Wrong Minecraft version** — Fabric's `Mod 'X' (x) <ver> requires … of 'Minecraft'
   (minecraft), but only the wrong version is present: <mc>!`, shown under the same
   `Incompatible mods found!` screen as a missing dependency but a different fix (a build for
   this Minecraft version). Added for spec `0029`; see §10.

### 6.3 mclo.gs analyse API

[mclo.gs](https://mclo.gs) = log-paste service with an analysis endpoint. Posting a log
returns a structured analysis (detected problems with line references). Relevant endpoints:
`POST https://api.mclo.gs/1/log` (upload) and `POST https://api.mclo.gs/1/analyse`
(analyse). Useful as a **second opinion** alongside our own heuristics, never the sole
authority. [S14]

> **Product implication.** Combine **our own deterministic heuristics** (regex/pattern over
> the category list) with the mclo.gs analysis, then drive a **guided remediation loop**
> (Phase 4). Per [Constitution P3](../memory/constitution.md#principle-3--validation-discipline),
> a remediation is proposed, not silently applied.

### 6.4 Applying a fix to the pack

Spec `0030` applies a remediation as a change to the pack. Facts it relies on:

- **Removing a mod from a world that used it loses that mod's content.** A world stores blocks and
  items by registry name; when the mod is gone, Forge/NeoForge show a *missing registry entries*
  screen, and continuing strips them: blocks become air, items in inventories and containers vanish,
  dimensions from the mod stop existing. Putting the mod back afterwards does not restore them — only
  a world backup does. [S46] [S47] Hence: a removal is never part of "apply all", always carries this
  warning, and the user is told to back up worlds first.
- **A mod built for a newer Java than the pack's Minecraft needs is the wrong build, not a Java
  setting to change.** §2 gives the Java each Minecraft version needs; a class needing a newer Java
  (class-file major − 44, §6.2) means a build of that mod for the pack's version is the fix.
  (Derived from §2 and §6.2; no new source.)
- **Fabric names the replacement itself.** For a wrong-Minecraft-version mod, Fabric's error screen
  prints `Replace mod 'X' (x) <ver> with any version that is compatible with: minecraft <mc>` (the
  spike log in §10) — the `0006` resolution question "newest build for this loader + Minecraft".

---

## 7. Quests — FTB Quests

### 7.1 Storage format

FTB Quests stores its quest data as **SNBT** (stringified NBT — Minecraft's named-binary-tag
format in text form) on disk, typically under:

```
config/ftbquests/quests/
  chapters/<chapter>.snbt          # chapter + its quests, tasks, rewards, dependencies
  chapter_groups.snbt
  data.snbt
  reward_tables/<table>.snbt
  lang/<locale>.snbt               # translatable strings
```

(Exact paths vary by FTB Quests version; verify against the target version.) Quests,
tasks, rewards, and dependencies = nodes within these SNBT files. [S15]

### 7.2 Generating quests = generating SNBT

**No API creates quests at runtime** — quest *content* = the SNBT on disk.
So **programmatic quest creation means generating valid SNBT** with a **real SNBT
serializer** (preserving NBT typing: byte/int/long/float/double suffixes, lists, compound
tags), **never** string templating or regex. Hard requirement from
[Constitution P3](../memory/constitution.md#principle-3--validation-discipline). [S15]

### 7.3 KubeJS and the limits of `FTBQuestsEvents`

**KubeJS** = scripting mod using the **Rhino** JavaScript engine (ES6-ish), with scripts
organized into `kubejs/startup_scripts/`, `kubejs/server_scripts/`, and
`kubejs/client_scripts/` (each runs at a different lifecycle stage). Used for
custom recipes, items, and event handling. [S16]

KubeJS integrates with FTB Quests **only through the add-on "FTB XMod Compat"**, which
exposes **reactive** `FTBQuestsEvents` — e.g. `completed`, `started`, `customTask`,
`customReward`. These events let scripts **react to** quest progress and define
custom task/reward behavior; they **do not create the quest structure**. [S17]

> **Product implication.** Quest *authoring* (Phase 5) = **SNBT generation**. KubeJS is for
> the **dynamic behavior** layered on top (custom tasks/rewards, reacting to completion),
> via FTB XMod Compat. The two complementary, not interchangeable.

---

## 8. Packaging & distribution formats

A pack must ultimately be expressed in a format a launcher can install.

| Format | What it is | Role here |
| --- | --- | --- |
| **packwiz** | TOML-based, **git-friendly** pack definition: an `index.toml` plus per-mod `.pw.toml` files with source URLs, hashes, side, and version pins. Has a CLI and an HTTP "bootstrap" installer. [S18] | **Development source of truth** — the declarative, reproducible pack state ([Constitution P7](../memory/constitution.md#principle-7--declarative-reproducible-pack-state), [ADR 0005](./decisions/0005-packwiz-and-mrpack-pack-format.md)). |
| **`.mrpack`** | **Modrinth's** modpack format: a zip containing `modrinth.index.json` (files with hashes, env client/server, download URLs) plus an `overrides/` tree for configs. [S19] | **Primary export**; broad launcher support. |
| **CurseForge `manifest.json`** | CurseForge's modpack format: a zip with `manifest.json` referencing project+file IDs, plus an `overrides/` tree. [S20] | **Secondary export** (later phase; tied to CurseForge API/licensing). |

**Neither format can express an undetermined side.** packwiz's per-mod `side` is
`client` | `server` | `both` only [S18], and `.mrpack`'s per-file `env` is a
client/server pair of `required`/`optional`/`unsupported` with **no "unknown"** — and an
**omitted** `env` is read as required on both sides [S19]. So an `unknown` side (§3.1)
cannot be serialized honestly into either:

- **packwiz** → the write is **refused** with an actionable metadata error. Both alternatives
  lie: writing `both` fabricates compatibility, omitting `side` defaults to `both` anyway.
  Tradeoff accepted: a pack with an unsourced side cannot be built until the side is pinned.
- **`.mrpack`** → the mod is surfaced as **unmappable** and its entry **excluded**, the same
  treatment as an inexpressible hash algorithm (spec `0015` FR-5).
- Reading back a packwiz metafile with **no** `side` key yields `unknown` internally rather
  than inventing `both`; a present-but-unrecognized value stays a hard parse error.

**The `overrides/` tree is what makes an exported pack *the* pack.** Both `.mrpack` [S19] and
the CurseForge format [S20] carry non-mod content in an `overrides/` directory that a launcher
copies into the instance root on install — so mod configs (`config/`), KubeJS scripts
(`kubejs/`, §7 [S16]), the FTB Quests book (`config/ftbquests/`, §7 [S15]) and resource/shader
packs (`resourcepacks/`, `shaderpacks/`, §9 [S24]) travel there or not at all. The same
directory is a **data-exfiltration hazard**: it sits next to `saves/`, `logs/`,
`crash-reports/`, `backups/` and the launcher's account files ([S12] for `options.txt`, which
holds the local player's keybinds and video settings). Our export therefore collects content
under a **deny-by-default whitelist** of top-level folders, refuses world/log/backup/credential
names at any depth, and never duplicates `mods/` (the index already pins every jar). An export
that includes nothing is reported as **mods-only** rather than passing for a complete pack (spec
`0024`).

**Launchers.** **Prism Launcher** and the **Modrinth App** have the broadest interoperability
(both import `.mrpack`; Prism also imports CurseForge packs) — primary
targets for "produce an installable instance". [S21]

### 8.1 Prism Launcher instance layout (feeds spec `0025`)

A Prism/MultiMC instance is a **directory** of two documents plus a game root, which is why an
instance can be generated offline and imported by copying the folder in. [S26]

| Path | Contents |
| --- | --- |
| `mmc-pack.json` | `{ "formatVersion": 1, "components": [ { "uid", "version", … } ] }` — the version pins. |
| `instance.cfg` | INI `key=value`: `InstanceType=OneSix`, `name`, and per-instance overrides. |
| `minecraft/` | The game root — `mods/`, `config/`, `saves/`. (`.minecraft/` on legacy instances.) |

**Component `uid`s** are the ids Prism's metadata service publishes, not the loader names this
project uses internally: `net.minecraft`, `net.neoforged`, `net.minecraftforge`,
`net.fabricmc.fabric-loader`, `org.quiltmc.quilt-loader`. Fabric and Quilt loaders additionally
require **`net.fabricmc.intermediary` pinned to the Minecraft version** (not to the loader
build) — omitting it produces an instance that does not resolve. [S26]

- Each component's published versions are listed at
  `https://meta.prismlauncher.org/v1/<uid>/index.json` as `{ versions: [ { version, … } ] }`,
  so a generated instance can be **checked before it is written**. [S26]
- **Memory** is per-instance but **ignored unless `OverrideMemory=true`** is also set —
  writing `MaxMemAlloc` alone silently loses the sizing. [S26]
- **Java is not pinned by the pack.** Prism selects a compatible runtime itself from the
  version metadata (and offers to download one); the generated instance therefore records the
  required major version as a human note rather than fabricating a path that only exists on the
  authoring machine.
- `.mrpack` has **no field for memory or Java**, so the Modrinth App path cannot carry them
  [S19] — a difference worth stating to the user rather than papering over.

> **Product implication.** Dev in **packwiz** → **export** to `.mrpack` (and later
> CurseForge) → **install/launch** via Prism / Modrinth App. This chain underpins Phases 4
> and 7.

---

## 9. RAM & "heaviness" heuristics (feeds spec `0002`)

Modded Minecraft performance + memory characteristics that inform **System Requirements
Prediction**:

- **RAM scales with content, not just mod count.** A light Fabric performance pack may run
  in ~2–3 GB; a large kitchen-sink/tech pack commonly wants **6–8 GB+** of heap (`-Xmx`).
  Worldgen-heavy mods (biome/structure/dimension mods) and large content mods raise the
  budget most. [S22]
- **Don't over-allocate.** Setting `-Xmx` too high can *hurt* via longer garbage-collection
  pauses; recommendation = "enough headroom, not the whole machine." [S22]
- **Modded MC largely single-thread-bound.** Tick/worldgen work dominated by a few
  threads, so **single-core clock** matters more than core count for TPS — basis for
  the CPU hint. [S23]
- **GPU/VRAM mostly matters with shaders or HD textures.** Vanilla-ish rendering is light;
  **shaders (Iris/OptiFine) and high-resolution texture packs** drive GPU/VRAM
  needs — so a GPU note only emitted when those present. [S24]
- **Performance mods lower the budget.** **Sodium/Embeddium** (rendering), **Lithium**
  (general logic), **FerriteCore** (memory), **ModernFix**, etc. reduce CPU/RAM pressure;
  the heuristic should *credit* their presence. [S25]
- **Disk** ≈ sum of mod file sizes (from catalog metadata) + headroom for the
  world, caches, and logs. This part **deterministic** from the resolved file list. [S22]

> **Product implication.** spec `0002` uses **deterministic rules** for Java version
> (§2) and disk (sum of file sizes + headroom), and a **weighted heuristic** for
> RAM/CPU/GPU driven by mod count + per-category weights, with performance mods reducing
> the estimate. Every output carries a **confidence level and rationale**
> ([Constitution P9 / flag uncertainty](../memory/constitution.md#principle-9--simplicity-yagni--observability)).

### 9.1 The v1 category-weights table (implemented in code)

Concrete weights live in **`src/core/requirements/weights.ts`** as the single versioned
source (per spec `0002`'s open question), grounded in the guidance above and kept honest with a
confidence + rationale on every figure. They are a **conservative v1 heuristic**, *not* measured
facts, meant to be **calibrated** later against known public packs. Current shape:

- **Per-category heap (MB):** worldgen 40 (heaviest) → adventure 30 → magic/technology/mobs
  ~24–26 → storage/equipment/decoration/food/utility ~12–20 → library 4 → optimization 0.
  Unknown categories fall back to a neutral 15 MB **and lower the confidence**. [S22]
- **Performance-mod credit:** a known performance mod (Sodium/Embeddium, Lithium, FerriteCore,
  ModernFix, …) contributes **0** and multiplies the content score by **0.8** (credit). [S25]
- **Clamps:** recommended heap floored at ~2 GB and ceilinged at 16 GB (over-allocation hurts
  GC); minimum tier ≈ 66% of recommended; disk headroom 2 GB for world/caches/logs. [S22]

When these numbers change, update `weights.ts` and this note together (doc-map discipline).

---

## 10. Headless test boots

Feeds spec `0029`. Measured on 2026-12-04 (Windows 11, JDK 21, Fabric 1.21.1, loader 0.20.1) with HeadlessMC
3.0.0-RC9 [S27] and the mc-runtime-test helper mod [S28]; logs summarised in
[`specs/0029-test-boot-before-keep/evidencias/spike-2026-12-04.md`](../specs/0029-test-boot-before-keep/evidencias/spike-2026-12-04.md).

- **A Fabric client can start without a window or an account.** HeadlessMC's `-lwjgl` patch plus
  `--offline` reached a single-player world; the log shows `Setting user: Offline`. Its README says
  offline accounts are for headless CI use and do not let anyone play without owning Minecraft. [S27]
- **The game never exits on its own.** Without a helper it idles at the title screen. The
  mc-runtime-test mod joins a world and quits, logging `No tests found, Successfully finished.` then
  `Stopping!` with exit code 0. It is published under moving `<version>-latest` tags, so pin the
  file by checksum. [S28]
- **Fabric opens an error popup (Swing) on loading errors** unless `-Dfabric.noGui=true` is set;
  without a window the process then waits until killed (303.5 s in the spike). With the flag, the
  same failure exits with code 1 in 9.7 s after `Incompatible mods found!`. [S29]
- **A wrong-Minecraft-version mod** logs `Mod 'Fabric API' (fabric-api) 0.92.13+1.20.1 requires any
  version between 1.20 (inclusive) and 1.20.2- (exclusive) of 'Minecraft' (minecraft), but only the
  wrong version is present: 1.21.1!` — it names the mod and both versions, not a missing dependency.
- **Renderer replacements cannot be tested headless.** Sodium 0.8.13: its LWJGL check stops the game
  (`Installed version:` blank, exit 1); with `-Dsodium.checks.issue2561=false` it crashes with
  `Failed to create fence object`. Mods that require Sodium (e.g. Iris) inherit this. [S25]
- **A startup crash can still hang.** One run logged `A mod crashed on startup!` and did not exit
  until killed at the limit, so a runner must act on fatal log lines, not only on exit.
- **`Sound engine started` never appears headless** (`Error starting SoundSystem` instead); it is
  not a usable readiness marker.
- **Cost for a 2-mod pack:** first boot 130.5 s including about 0.9 GB of game files (assets 829 MB,
  libraries 66 MB); warm boots 60.6–65.7 s; the game process peaked at about 1.3 GB RAM.
- **Runner requirements:** the HeadlessMC 3.x `.jar` needs Java 25 (JDK 21 refused class file
  69.0); native runners with published sha256 exist for Windows, Linux and macOS. All 3.x releases so
  far are release candidates (RC2 2026-10-05 → RC9 2026-11-16). [S27]

---

## 11. Machine fit & performance tuning

Feeds spec `0027`. Checked 2026-12-05/06 against the sources below; the live readout of the
development laptop (16 GB, Intel Iris Xe + RTX 3050 4 GB) is in
[`specs/0027-machine-fit-tuning/evidencias/`](../specs/0027-machine-fit-tuning/evidencias/live-fit-2026-12-06.md).

### 11.1 Memory budget

- **OS reserve 4096 MB.** Windows 11 requires "4 gigabytes (GB) or greater" of memory [S30]. The
  fit verdict keeps that much for the operating system and never offers it to the game.
- **Java uses memory outside the heap.** `-Xmx` caps only the Java heap; the JVM also uses native
  memory for class metadata, threads, compiled code, garbage-collector structures and more, which
  Native Memory Tracking reports separately [S31]. The budget reserves **1024 MB** for this. That
  figure is a conservative **v1 choice of this project**, not a measured constant (calibrate later,
  spec `0027` Q2).
- **Budget = total − 4096 − 1024 MB.** The suggested `-Xmx` is `min(pack recommendation, budget)`;
  it is never above the budget (spec `0027` FR-2).
- **Free memory now.** Node's `os.freemem()` returns "the amount of free system memory"; `os.totalmem()`
  and `os.availableParallelism()` give total memory and logical processors [S32].
- **Launchers check free memory at launch.** Prism Launcher (since PR #5249, merged 2026-04) compares
  the larger of the instance's `MinMemAlloc`/`MaxMemAlloc` with the RAM available right now and, when
  it is short, shows "Not enough RAM … Continue anyway?" with **No** as the default; answering No stops
  the launch [S33]. So free memory below the chosen `-Xmx` is always a warning.
- **Distant Horizons' own memory advice:** "For CPUs with 4-8 cores: try allocating 6-8 GB; for CPUs
  with 10+ cores: 12-16 GB" (its stutter FAQ) [S41]. The fit uses the lower end (6144 MB) as the
  recommendation floor when the mod is present, to avoid over-allocation (§9).
- **Modrinth tags Distant Horizons `optimization`**, so spec `0002`'s heuristic credits it as a
  performance mod (weight 0). The heavy-feature table (§11.6) is what corrects for it.

### 11.2 Graphics cards on Windows

- `Win32_VideoController.AdapterRAM` is a **`uint32`** in bytes, mapped to the registry's
  `HardwareInformation.MemorySize` [S35], which the display driver documentation defines as a ULONG
  [S35]. A 32-bit value cannot hold 4 GB or more: on the development laptop the RTX 3050 (4 GB) reads
  `4293918720`. Values at or above `0xFFF00000` are therefore treated as **unknown**, never as a size.
- The display driver also writes **`HardwareInformation.qwMemorySize`** (64-bit) under
  `HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\NNNN`, matched to
  the adapter by `MatchingDeviceId` [S36]. It is not described in Microsoft's driver page; it is
  community-documented and was read live on the development laptop (`4294967296` for the RTX 3050;
  absent for the Intel Iris Xe, whose `AdapterRAM` of 2 GB is memory shared with the system).
- **Integrated vs dedicated** is decided from the PCI vendor id (`10DE` NVIDIA, `1002` AMD, `8086`
  Intel [S38]) plus the adapter name: NVIDIA cards are dedicated; Intel graphics are integrated except
  numbered Arc A/B cards; AMD "RX / Pro / R9 nnn" are dedicated and "Radeon(TM) Graphics", "Vega N
  Graphics", "Radeon nnnM" are integrated. Anything else is **unknown**. These are naming rules, not a
  vendor API.
- Other operating systems: graphics cards are reported unknown (not supported yet). Linux routing
  would use PRIME environment variables, which Prism's own "use discrete GPU" option sets — not tested
  (spec `0027` Q1).

### 11.3 Per-program graphics preference (Windows)

- Windows' Settings → System → Display → Graphics page sets a GPU preference per program [S37].
  The choice is stored per user under **`HKCU\Software\Microsoft\DirectX\UserGpuPreferences`**, one
  `REG_SZ` value per program, **named by the program's full path with `\` separators**, holding
  `GpuPreference=1;` (power saving) or `GpuPreference=2;` (high performance) [S37].
- **Microsoft does not document the format as an API**; the source is a Microsoft-hosted forum answer
  [S37]. A read-only look at the development laptop's own key (2026-12-06) confirmed the format and
  showed that Windows stores **other pairs in the same value** (e.g. `AppStatus=4096;GpuPreference=2;`),
  so a change must keep every other pair and replace only `GpuPreference`.
- The preference applies when the program starts, so the assistant cannot prove it took effect by
  reading the value back: the proof is the **next game log's renderer line** (§11.4).

### 11.4 Game-log signals (after-session check)

- **Renderer.** Sodium logs `OpenGL Vendor:`, `OpenGL Renderer:` and `OpenGL Version:` at startup
  (logger `Sodium-EarlySetup`) [S39]. Forge's early loading screen logs
  `GL info: <renderer> GL version <version>, <vendor>` [S42]; NeoForge's loading screen logs the same
  `GL info:` line (e.g. `GL info: NVIDIA GeForce RTX 4060 Laptop GPU/PCIe/SSE2 GL version 3.3.0 …`) [S42].
  A vanilla client logs neither, so without these mods the GPU used is **unknown**.
- **Timestamps.** The vanilla client log pattern is `[%d{HH:mm:ss}] [%t/%level]: %msg` [S43]; Forge and
  NeoForge prefix a date (`[06Dec2026 18:00:00.000]`, month name in the system language). Startup time
  is measured from the first line to `Sound engine started` (a real client; it never appears headless,
  §10).
- **Tick lag.** The server thread logs `Can't keep up! Is the server overloaded? Running <n>ms or <n>
  ticks behind` when ticks fall behind; seen in public logs of vanilla-derived servers and in the
  spec `0027` problem session (up to 28 s behind) [S44].
- **Out of memory:** `java.lang.OutOfMemoryError` (§6.2).

### 11.5 Tuning-profile config keys (verified in each mod's source)

| Mod | File (game folder) | Key | Verified in | Source |
| --- | --- | --- | --- | --- |
| Distant Horizons | `config/DistantHorizons.toml` | `[client.advanced.graphics.quality] lodChunkRenderDistanceRadius` (min 32, default 256, max 4096 chunks) | 2.4.5b, 3.0.0b, 3.4.0 | [S41] |
| Distant Horizons | same | `[common.multiThreading] numberOfThreads` (1 … processor threads) | 2.4.5b, 3.0.0b, 3.4.0 | [S41] |
| Sodium | `config/sodium-options.json` | `performance.use_entity_culling`, `use_fog_occlusion`, `use_block_face_culling` (booleans, default `true`) | 0.5.11 (MC 1.20.1), 0.6.13 (MC 1.21.1) | [S39] |
| Embeddium | `config/embeddium-options.json` | same three keys (file name is the mod id + `-options.json`) | source branch `20.1` (MC 1.20.1) | [S40] |

- Distant Horizons' table names follow its config classes (`Client.Advanced.Graphics.Quality`,
  `Common.MultiThreading`); a pack's shipped `DistantHorizons.toml` shows the same tables [S41].
- Distant Horizons' own thread presets: **Low impact = ceil(25 % of processor threads)**, Balanced 50 %,
  Aggressive 75 % [S41]. The profile caps threads at the Low-impact value.
- Sodium/Embeddium write their options with Gson's lower-case-with-underscores naming, which is why the
  Java field `useEntityCulling` appears as `use_entity_culling` [S39][S40].
- **Version gating rule:** a setting is changed only when the mod's own file already contains that exact
  key with a value of the expected type; a missing key is "not applicable" and never added.

### 11.6 Heavy features

| Kind | Mods (Modrinth slug) | Cost recorded | Source |
| --- | --- | --- | --- |
| Far terrain | Distant Horizons (`distanthorizons`), Voxy (`voxy`) | processor + graphics card; DH memory advice 6–8 GB (§11.1) | [S41], [S45] |
| Shader loader | Iris (`iris`), Oculus (`oculus`) | graphics card and its memory (§9) | [S24], [S45] |
| Physics | Valkyrien Skies (`valkyrien-skies`) | processor (not quantified) | [S45] |
| Audio ray tracing | Sound Physics Remastered (`sound-physics-remastered`) | processor (its changelog records sound-bounce cost fixes; not quantified) | [S45] |
| Dense worldgen | Terralith (`terralith`), Tectonic (`tectonic`) | processor during generation (not quantified; worldgen weight in §9.1) | [S22], [S45] |

A cost no source quantifies is shown without a number. The table lives in
`src/core/fit/heavy-features.ts`; update both together.

### 11.7 Prism Launcher writes instance settings back

Prism keeps each instance's `instance.cfg` in memory. When the game stops,
`BaseInstance::setRunning(false)` updates `totalTimePlayed`/`lastTimePlayed`, and every setting change
makes `INISettingsObject` save the **whole file from memory** [S34] — so an edit made while Prism runs
is overwritten. The per-instance Java path is `JavaPath`, used only when `OverrideJavaLocation=true`;
memory is `MaxMemAlloc`/`MinMemAlloc` under `OverrideMemory=true` [S34] (§8.1). Prism's program is
named `prismlauncher` (`prismlauncher.exe` on Windows) [S34].

---

## 12. Sign-in-based language models (Claude Code, Codex)

Feeds spec `0031` / [ADR 0013](./decisions/0013-sign-in-cli-as-language-model.md). Checked 2026-12-06
against the official docs below **and** each CLI's `--help` on this machine (Claude Code 2.1.282,
Codex CLI 0.153.4). Flags change between versions — re-verify on a major upgrade.

### 12.1 Claude Code (`claude`)

- **Non-interactive run:** `-p`/`--print`; the prompt is read from stdin when piped. `--output-format
  json` prints one result object; with `--json-schema <schema>` the validated answer is in
  `structured_output`, and a run is failed when `is_error` is `true` or `structured_output` is absent
  [S48] [S50]. Measured result fields: `type`, `subtype`, `is_error`, `result`, `session_id`, `usage`,
  `modelUsage`, `total_cost_usd`, `num_turns`, `terminal_reason`.
- **Model-only switches:** `--system-prompt` replaces the whole default prompt; `--tools ""` disables
  all built-in tools (it does not affect MCP tools — deny those with `--disallowedTools "mcp__*"`);
  `--strict-mcp-config` skips MCP servers from `.mcp.json`, `~/.claude.json` and plugins;
  `--setting-sources` picks which of user/project/local settings load (empty = none);
  `--disable-slash-commands` disables skills/commands; `--no-session-persistence` saves no session
  (print mode only) [S48].
- **Auth order** (first match wins): cloud-provider switches (`CLAUDE_CODE_USE_BEDROCK|VERTEX|
  FOUNDRY`) → `ANTHROPIC_AUTH_TOKEN` → `ANTHROPIC_API_KEY` (always used in `-p` when present) →
  `apiKeyHelper` → `CLAUDE_CODE_OAUTH_TOKEN` → profiles → the subscription sign-in from `/login` [S49].
  So removing the first three from the environment (and loading no settings) leaves the sign-in.
  `--bare` would *not* work: it never reads OAuth [S48] [S49].
- **Sign-in check:** `claude auth status` prints JSON and exits 0 when logged in, 1 when not;
  `authMethod` ∈ `none`, `claude.ai`, `oauth_token`, `api_key`, `api_key_helper`, `third_party` [S48].
  Measured signed-out: `{"loggedIn": false, "authMethod": "none", …}`, exit 1. Sign in with
  `claude auth login` [S48].

### 12.2 Codex CLI (`codex`)

- **Non-interactive run:** `codex exec`; `-` (or no prompt) reads the prompt from stdin; progress goes
  to stderr, the final message to stdout; `-o/--output-last-message <file>` also writes it to a file;
  `--output-schema <file>` makes the final answer match a JSON Schema [S51] [S52].
- **Sandboxing switches:** `exec` defaults to a read-only sandbox (`--sandbox read-only` makes it
  explicit); `approval_policy = "never"` is the non-interactive policy (`-c` overrides config) [S51]
  [S52]; `--ignore-user-config` skips `$CODEX_HOME/config.toml` while auth still uses `CODEX_HOME`;
  `--ignore-rules` skips execpolicy rules; `--ephemeral` writes no session files;
  `--skip-git-repo-check` allows a non-repository folder; `-C/--cd` sets the working root;
  `--disable <feature>` turns a feature off [S51] [S52]. Measured: with `shell_tool`, `unified_exec`,
  `apps`, `plugins`, `multi_agent`, `browser_use`, `computer_use`, `image_generation`, `view_image`,
  `hooks` disabled, Codex reported no shell tool and could not run a command; no session file was
  written.
- **Auth:** `codex exec` reuses the saved CLI sign-in by default; `CODEX_API_KEY` (and an
  `OPENAI_API_KEY` login) are the API-key route [S51]. `codex login status` prints the active method
  and exits 0 when logged in [S52]; measured text for a ChatGPT sign-in: `Logged in using ChatGPT`.
  Sign in with `codex login` [S52].

### 12.3 Starting them on Windows without a shell

- npm installs a `.cmd` shim; Node runs `.bat`/`.cmd` only through a shell or `cmd.exe`, and since
  the April 2024 security release refuses them in `spawn` without `shell` (CVE-2024-27980) [S53].
  `cmd.exe` re-parses every argument, so the adapters start the **native executable** instead.
- Where it lives (measured): Claude Code's native installer puts `claude.exe` on `PATH`; its npm
  package ships `node_modules/@anthropic-ai/claude-code/bin/claude.exe` (the shim calls it directly).
  The Codex npm launcher (`bin/codex.js`, Apache-2.0) runs
  `@openai/codex-<platform>/vendor/<target-triple>/bin/codex(.exe)`, e.g.
  `x86_64-pc-windows-msvc` for Windows x64 [S52].
- Killing a whole tree on Windows: `taskkill /pid <pid> /T /F` [S53].

---

## Sources

> Links = research trail. Per the maintenance note, **re-verify
> version-specific facts** before encoding them in code; the ecosystem changes frequently
> and some pages track "latest."

- **[S1]** NeoForged — project site & docs: <https://neoforged.net/> · <https://docs.neoforged.net/>
- **[S2]** MinecraftForge — <https://files.minecraftforge.net/> and Forge docs: <https://docs.minecraftforge.net/>
- **[S3]** Fabric wiki — `fabric.mod.json` spec: <https://wiki.fabricmc.net/documentation:fabric_mod_json> · Fabric API: <https://fabricmc.net/>
- **[S4]** Quilt — <https://quiltmc.org/> and `quilt.mod.json` reference: <https://quiltmc.org/en/usage/manifest/>
- **[S5]** Sinytra Connector — <https://github.com/Sinytra/Connector> · <https://modrinth.com/mod/connector>
- **[S6]** Minecraft Java release history / cadence — <https://minecraft.wiki/w/Java_Edition_version_history>
- **[S7]** Minecraft Java requirements (bundled Java per version) — <https://help.minecraft.net/hc/en-us/articles/360035131371> · Mojang notes on Java 17 (1.18) and Java 21 (1.20.5+).
- **[S8]** Modrinth API docs (v2 / Labrinth): <https://docs.modrinth.com/>
- **[S9]** Modrinth API — rate limits & required User-Agent: <https://docs.modrinth.com/#section/Ratelimits> and API intro.
- **[S10]** CurseForge for Studios / Core API (`x-api-key`, approval, licensing): <https://docs.curseforge.com/> · <https://console.curseforge.com/>
- **[S11]** NeoForge / Forge `mods.toml` (`neoforge.mods.toml`) dependency fields: <https://docs.neoforged.net/docs/gettingstarted/modfiles/> · <https://docs.minecraftforge.net/en/latest/gettingstarted/modfiles/>
- **[S12]** Minecraft keybinding storage (`options.txt`) — <https://minecraft.wiki/w/Options.txt> · Fabric key-binding docs: <https://docs.fabricmc.net/develop/keybindings>
- **[S13]** Minecraft crash reports & logs — <https://minecraft.wiki/w/Crash_report> · <https://minecraft.wiki/w/Log>
- **[S14]** mclo.gs API — <https://api.mclo.gs/> (endpoints `/1/log`, `/1/analyse`)
- **[S15]** FTB Quests (storage/SNBT) — <https://github.com/FTBTeam/FTB-Quests> · FTB wiki: <https://ftb.team/>
- **[S16]** KubeJS docs (Rhino, script folders) — <https://kubejs.com/> · <https://wiki.latvian.dev/>
- **[S17]** FTB XMod Compat (`FTBQuestsEvents` for KubeJS) — <https://www.curseforge.com/minecraft/mc-mods/ftb-xmod-compat> · <https://modrinth.com/mod/ftb-xmod-compat>
- **[S18]** packwiz — <https://packwiz.infra.link/> · <https://github.com/packwiz/packwiz>
- **[S19]** Modrinth `.mrpack` format spec — <https://docs.modrinth.com/docs/modpacks/format_definition/> · <https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack>
- **[S20]** CurseForge modpack `manifest.json` format — community/launcher docs (e.g. Prism / MultiMC) and CurseForge export.
- **[S21]** Prism Launcher — <https://prismlauncher.org/> · Modrinth App — <https://modrinth.com/app>
- **[S22]** Modded RAM/`-Xmx` guidance — server/launcher community docs (e.g. Modrinth/Prism help, common pack overview pages). Re-verify; treat as guidance, not exact thresholds.
- **[S23]** Single-thread-bound nature of MC ticks/worldgen — performance-mod docs (Lithium/Sodium) and community profiling write-ups.
- **[S24]** Iris/OptiFine shaders & HD textures GPU/VRAM impact — <https://irisshaders.dev/> and texture-pack resolution guidance.
- **[S25]** Performance mods — Sodium <https://modrinth.com/mod/sodium>, Lithium <https://modrinth.com/mod/lithium>, FerriteCore <https://modrinth.com/mod/ferrite-core>, ModernFix <https://modrinth.com/mod/modernfix>, Embeddium <https://modrinth.com/mod/embeddium>.
- **[S27]** HeadlessMC (MIT) — <https://github.com/headlesshq/headlessmc> · releases <https://github.com/headlesshq/headlessmc/releases>
- **[S28]** mc-runtime-test (MIT) — <https://github.com/headlesshq/mc-runtime-test-mod>
- **[S29]** Fabric Loader `SystemProperties.java` — `fabric.noGui`: "whether to disable the swing gui popup when error occurred" — <https://github.com/FabricMC/fabric-loader/blob/master/src/main/java/net/fabricmc/loader/impl/util/SystemProperties.java>
- **[S30]** Microsoft — Windows 11 requirements ("Memory: 4 gigabytes (GB) or greater"): <https://learn.microsoft.com/en-us/windows/whats-new/windows-11-requirements>
- **[S31]** Oracle — Native Memory Tracking (JVM memory outside the Java heap): <https://docs.oracle.com/en/java/javase/21/vm/native-memory-tracking.html>
- **[S32]** Node.js — `os.totalmem()`, `os.freemem()`, `os.availableParallelism()`: <https://nodejs.org/api/os.html>
- **[S33]** Prism Launcher — PR #5249 "Warn user on launch if there is not enough available RAM" (`launcher/minecraft/launch/EnsureAvailableMemory.cpp`, merged 2026-04): <https://github.com/PrismLauncher/PrismLauncher/pull/5249>; PR #436 "Validate maximum memory allocation": <https://github.com/PrismLauncher/PrismLauncher/pull/436>
- **[S34]** Prism Launcher source (develop, read 2026-12-06): `launcher/BaseInstance.cpp` (`setRunning`), `launcher/settings/INISettingsObject.cpp` (`changeSetting` → `doSave`), `launcher/minecraft/MinecraftInstance.cpp` (`OverrideJavaLocation`/`JavaPath`, `OverrideMemory`/`MaxMemAlloc`), `CMakeLists.txt` (`Launcher_APP_BINARY_NAME "prismlauncher"`): <https://github.com/PrismLauncher/PrismLauncher>
- **[S35]** Microsoft — `Win32_VideoController` (`AdapterRAM`: uint32, MappingStrings `HardwareInformation.MemorySize`): <https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-videocontroller>; "Registering Hardware Information" (MemorySize is a ULONG): <https://learn.microsoft.com/en-us/windows-hardware/drivers/display/registering-hardware-information>
- **[S36]** `HardwareInformation.qwMemorySize` (64-bit video memory in the display class key) — community documentation: <https://superuser.com/questions/1461858/fetch-correct-vram-for-gpu-via-command-line-on-windows> · <https://stackoverflow.com/questions/68274009/wmi-win32-videocontroller-ram-4gb-limit>; read live on the development laptop (spec `0027` evidencias).
- **[S37]** Per-program graphics preference — Microsoft-hosted forum answer giving `HKEY_USERS\<user>\Software\Microsoft\DirectX\UserGpuPreferences`, value = full program path, `"GpuPreference=1;"` / `"GpuPreference=2;"`: <https://learn.microsoft.com/en-us/archive/msdn-technet-forums/faaa3a92-ed9a-4878-82b9-a43e175cc6e4>; DirectX blog on the Graphics settings page: <https://devblogs.microsoft.com/directx/navigating-the-redesigned-graphics-settings-page>; value format with extra pairs observed read-only on the development laptop (2026-12-06).
- **[S38]** PCI ID repository — vendors `10de` NVIDIA, `1002` AMD/ATI, `8086` Intel: <https://pci-ids.ucw.cz/>
- **[S39]** Sodium — `SodiumGameOptions.java` at tags `mc1.20.1-0.5.11` and `mc1.21.1-0.6.13` (file `sodium-options.json`, `PerformanceSettings`, Gson `LOWER_CASE_WITH_UNDERSCORES`): <https://github.com/CaffeineMC/sodium>; renderer log lines, commit 602442a "Log information about the render device on startup": <https://github.com/CaffeineMC/sodium/commit/602442ac10738eb50d57a571bafdb3766d08cb86>
- **[S40]** Embeddium — `forge/src/main/java/me/jellysquid/mods/sodium/client/gui/SodiumGameOptions.java` on branch `20.1` (file `MODID + "-options.json"`, `MODID = "embeddium"`): <https://github.com/FiniteReality/embeddium/tree/20.1>
- **[S41]** Distant Horizons — core `Config.java` at tags 2.4.5b, 3.0.0b, 3.4.0 and `ThreadPresetConfigEventHandler.java` (3.4.0): <https://gitlab.com/distant-horizons-team/distant-horizons-core>; FAQ on its Modrinth page ("My game is stuttering": RAM advice, lower CPU load): <https://modrinth.com/mod/distanthorizons>; a shipped pack config showing the TOML tables: <https://github.com/TerraFirmaGreg-Team/Modpack-Modern/blob/dev/config/DistantHorizons.toml>
- **[S42]** Forge early display — `fmlearlydisplay/.../DisplayWindow.java` (1.20.1) logs `GL info: … GL version …, …`: <https://github.com/MinecraftForge/MinecraftForge/blob/1.20.1/fmlearlydisplay/src/main/java/net/minecraftforge/fml/earlydisplay/DisplayWindow.java>; NeoForge `LoadingScreenRenderer` line in a public log: <https://gist.github.com/2222BUG/bf203ee90014c9a86e75d5ac79baceeb>
- **[S43]** Mojang client log configuration `client-1.12.xml` (pattern `[%d{HH:mm:ss}] [%t/%level]: %msg%n`): <https://launcher.mojang.com/v1/objects/ef4f57b922df243d0cef096efe808c72db042149/client-1.12.xml>
- **[S44]** "Can't keep up! Is the server overloaded? Running …ms or … ticks behind" in public logs: <https://github.com/PaperMC/Paper/issues/3103> · <https://github.com/AztechMC/Modern-Industrialization/issues/1099>
- **[S45]** Modrinth project pages (descriptions/categories, read 2026-12-06): Iris <https://modrinth.com/mod/iris>, Oculus <https://modrinth.com/mod/oculus>, Voxy <https://modrinth.com/mod/voxy>, Valkyrien Skies <https://modrinth.com/mod/valkyrien-skies>, Sound Physics Remastered <https://modrinth.com/mod/sound-physics-remastered>, Terralith <https://modrinth.com/mod/terralith>, Tectonic <https://modrinth.com/mod/tectonic>
- **[S46]** Removing mods from a modded world — missing registry entries, blocks become air, items vanish, irreversible once accepted: <https://mc-node.net/blog/en/update-modpack-without-losing-world> (community guide; matches Forge/NeoForge behaviour, re-verify per loader)
- **[S47]** "How to safely remove a mod from an existing Minecraft world" — <https://jaakoby.github.io/guides/removing-a-mod-from-an-existing-world.html> and <https://jaakoby.github.io/fix/registry-remap.html> (community guide)
- **[S48]** Claude Code CLI reference — commands (`claude auth status` JSON, exit codes, `authMethod`; `claude auth login`) and flags (`-p`, `--output-format`, `--json-schema`, `--system-prompt`, `--tools`, `--disallowedTools`, `--strict-mcp-config`, `--setting-sources`, `--disable-slash-commands`, `--no-session-persistence`, `--bare`), read 2026-12-06: <https://code.claude.com/docs/en/cli-reference>; plus `claude --help` of Claude Code 2.1.282 (measured)
- **[S49]** Claude Code authentication — authentication precedence (cloud providers → `ANTHROPIC_AUTH_TOKEN` → `ANTHROPIC_API_KEY` → `apiKeyHelper` → `CLAUDE_CODE_OAUTH_TOKEN` → profiles → subscription `/login`), read 2026-12-06: <https://code.claude.com/docs/en/authentication>
- **[S50]** Claude Code structured outputs — `structured_output` on the result, `is_error` / missing output = failure: <https://code.claude.com/docs/en/agent-sdk/structured-outputs>
- **[S51]** Codex non-interactive mode — `codex exec`, stdin prompt (`-`), read-only default, `--ephemeral`, `--ignore-user-config`, `--ignore-rules`, `--output-schema`, `-o`, saved CLI auth by default, `CODEX_API_KEY`, `--skip-git-repo-check`, read 2026-12-06: <https://developers.openai.com/codex/noninteractive>
- **[S52]** Codex CLI reference (`codex login status` exits 0 when logged in; `--sandbox`, `--ask-for-approval never`, `-c`, `--output-schema`, `-o`) and configuration reference (`approval_policy = never` for non-interactive runs): <https://developers.openai.com/codex/cli/reference> · <https://developers.openai.com/codex/config-reference>; plus `codex exec --help`, `codex login --help`, `codex features list` of Codex CLI 0.153.4 and its npm launcher `bin/codex.js` (measured)
- **[S53]** Node.js `child_process` — spawning `.bat`/`.cmd` files on Windows needs a shell or `cmd.exe`: <https://nodejs.org/api/child_process.html#spawning-bat-and-cmd-files-on-windows>; April 2024 security release (CVE-2024-27980, `spawn` refuses `.bat`/`.cmd` without `shell`): <https://nodejs.org/en/blog/vulnerability/april-2024-security-releases-2>; `taskkill /T /F`: <https://learn.microsoft.com/windows-server/administration/windows-commands/taskkill>
