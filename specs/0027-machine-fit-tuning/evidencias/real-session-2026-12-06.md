# Real game session — spec 0027 (2026-12-06)

The owner's real Prism Launcher instance (a 300+ mod NeoForge pack with Iris, Terralith, Tectonic and
Distant Horizons), read **without writing anything**: `fit`, `tune --gpu` as a preview, and
`fit --after-session` on the instance's own last `latest.log` (a session the owner played). No file
in the instance changed (checked with `find -newer` after the run). Paths shortened to `<Prism>`.

What it shows for FR-4 / AC-2 ("verified by effect"):

- The Java that Prism uses for this instance (`java-runtime-delta\bin\javaw.exe`) already carries
  `GpuPreference=2;` in the Windows per-program graphics preference. It was set by hand during the
  troubleshooting session described in §2, before this feature existed; `mpa tune --gpu` reads it and
  says "already set" instead of proposing a write.
- The real session's log line `OpenGL Renderer: NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2` is read
  by the after-session check and classified as the **dedicated** card, so the routing state reads
  "Set to the separate graphics card, and the last game session used it".
- The write path itself (missing/malformed value rewritten, read back, exact undo) was exercised live
  on a throwaway per-user key (`live-fit-2026-12-06.md`); this file covers the effect on a real game.

The same run also reproduced §2's other causes from real data: the pack is set to 8192 MB with 1.1 GB
free (warning shown), and Distant Horizons at a 128-chunk radius with 35 "Can't keep up" events (worst
16.9 s) in that session; `tune` proposes 128 → 64 with the reason and source.

Found and fixed: the after-session text printed "Graphics card used" twice (test added, red on the
old code).

```text
$ mpa fit --instance "<Prism>/Dungeon Heroes (RPG Series)"
Fits if you close other programs (free about 7.9 GB more). Memory: 8.0 GB.

This PC
  Memory:     15.7 GB total, 1.1 GB free now
  Processor:  16 threads
  System:     win32 10.0.26300
  Graphics:   NVIDIA GeForce RTX 3050 Laptop GPU — dedicated, 4.0 GB video memory
              Intel(R) Iris(R) Xe Graphics — integrated, 2.0 GB video memory reported (shared with the system)

How the memory was worked out
  • Total memory 16069 MB − 4096 MB for the operating system − 1024 MB Java uses outside the game's memory = 10949 MB this PC can give the game.
  • The pack wants 8192 MB (at least 2048 MB). Suggested memory: the smaller of that and 10949 MB = 8192 MB.
  • To start now it needs 8192 MB + 1024 MB = 9216 MB free; 1089 MB is free.

Heavy parts of this pack
  • Iris Shaders: loads shader packs, which run on the graphics card and need its own memory.
  • Terralith: adds many new biomes, so new land takes more work to generate.
  • Tectonic: reshapes terrain generation, so new land takes more work to generate.

Graphics
  • Graphics card matters for this pack: Iris Shaders is in the pack. Shaders run on the graphics card; a separate card with at least 4 GB of its own memory is recommended (DOMAIN-KNOWLEDGE §9).

  Graphics card for the game: Set to the separate graphics card, and the last game session used it. The last game session used NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2 (dedicated).
    Java: <Prism>\java\java-runtime-delta\bin\javaw.exe
    Windows setting: GpuPreference=2;

Watch out
  ⚠ Only 1089 MB is free and the game is set to 8192 MB: Prism Launcher will stop with "Not enough RAM" unless you choose to continue, and the game would then slow down. Close other programs first.
exit 0
$ mpa tune --instance "<Prism>/Dungeon Heroes (RPG Series)" --gpu   (preview only)
Fits if you close other programs (free about 7.9 GB more). Memory: 8.0 GB.

1 change(s) proposed:
  • Far terrain distance (chunks): 128 → 64   (minecraft/config/DistantHorizons.toml, client.advanced.graphics.quality.lodChunkRenderDistanceRadius)
      Why: The far terrain is built for the whole circle around you, so halving the distance cuts that work to a quarter. The mod's own advice for stutter is to lower its load. [DOMAIN-KNOWLEDGE §11.5 [S41]]
  Graphics card: Java is already set to use the separate graphics card.

Left as they are:
  - minecraft/config/DistantHorizons.toml (common.multiThreading.numberOfThreads): Not applicable: this Distant Horizons version does not have this setting (checked on 2.4.5b, 3.0.0b, 3.4.0).
  - minecraft/config/sodium-options.json (performance.use_entity_culling): Already fine (true).
  - minecraft/config/sodium-options.json (performance.use_fog_occlusion): Already fine (true).
  - minecraft/config/sodium-options.json (performance.use_block_face_culling): Already fine (true).

Preview only — nothing changed. Re-run with --apply to make these changes (a backup is taken first; undo with 'mpa undo').
exit 0
$ mpa fit --after-session --instance "<Prism>/Dungeon Heroes (RPG Series)"
Read the last game session. There is no earlier session recorded by a tuning change to compare it with.
  Graphics card used: NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2 (dedicated)

  Graphics card used: NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2 (dedicated)
  Startup time: 115 s
  World fell behind ("Can't keep up"): 35 time(s), worst 16889 ms
  Ran out of memory: no

  Graphics card for the game: Set to the separate graphics card, and the last game session used it. The last game session used NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2 (dedicated).
    Java: <Prism>\java\java-runtime-delta\bin\javaw.exe
    Windows setting: GpuPreference=2;
exit 0
```
