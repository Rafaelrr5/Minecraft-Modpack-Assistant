# Live evidence — spec 0031 (2026-12-06)

Machine: Windows 11, Node 22, Codex CLI 0.153.4 signed in with ChatGPT (`codex login status` →
"Logged in using ChatGPT"); Claude Code 2.1.282 **signed out** (its stored sign-in had expired).
No API key variables were set (`NVIDIA_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`,
`OPENAI_API_KEY`, `CODEX_API_KEY`, `ANTHROPIC_API_KEY` all unset; checked by presence only).
Runs from a throwaway folder outside the repository; paths below are relative or shown as
`<tmp>`. Nothing was written to any instance.

## 1. `mpa assistant` — auto-detected Codex (AC-3, AC-4)

`MPA_LLM_PROVIDER` unset, so the selector found no key, Claude Code signed out, Codex signed in.
Scripted stdin:

```text
I want a small vanilla-plus singleplayer pack for Minecraft 1.21.1 on Fabric with Sodium and Lithium. Please build the brief and check that those mods resolve.
Thanks. In one sentence, what did the checks find?
exit
```

stdout (the conversation):

```text
Using the Codex chat model for this guided session. Your messages go to OpenAI through your Codex sign-in (your ChatGPT plan's limits apply).
Heads up: to understand your requests I send your messages to the configured LLM provider. Pinning, compatibility and conflict facts always come from the deterministic engine, not the model. Type "quit" to leave at any time.
you: Your brief is ready for a small vanilla-plus singleplayer pack on Minecraft 1.21.1 with Fabric. Sodium and Lithium resolved successfully: the tool pinned two mods, meaning it selected exact versions. Defaults were applied for playstyle, performance budget, difficulty, and required mechanics. No files were written.
you: The brief validated successfully, and Sodium and Lithium resolved to exact versions; conflict checks have not run yet.
you: Ending the session. Nothing was written to your instance unless you explicitly confirmed it.
```

stderr (logs — sizes and step names only, never content):

```text
INFO llm egress disclosed
INFO routed step
INFO routed step
```

Wall time 17.8 s for the whole session. The answer reports a pinned brief and two resolved mods,
which only the app's `build_brief` and `resolve_mods` tools produce; §2 shows those calls explicitly.

## 2. Same session wiring with each model turn's tool calls printed (AC-4)

`run-assistant-evidence.mts` (kept outside the repo) wires `runAssistantSession` exactly as
`mpa assistant` does, wrapping the Codex model to print the tool calls it returned. Scripted stdin:

```text
I want a small vanilla-plus singleplayer pack for Minecraft 1.21.1 on Fabric with Sodium and Lithium. Please build the brief and check that those mods resolve.
Do Sodium and Lithium conflict with each other? Use the conflict check.
exit
```

Output:

```text
Heads up: to understand your requests I send your messages to the configured LLM provider. Pinning, compatibility and conflict facts always come from the deterministic engine, not the model. Type "quit" to leave at any time.
you: I want a small vanilla-plus singleplayer pack for Minecraft 1.21.1 on Fabric with Sodium and Lithium. Please build the brief and check that those mods resolve.
[model turn 1, 5389 ms] tool calls: build_brief({"theme":"Small vanilla-plus pack with Sodium and Lithium","minecraftVersion":"1.21.1","loader":"fabric","distribution":"singleplayer"})
[model turn 2, 4373 ms] tool calls: resolve_mods({"include":["sodium","lithium"]})
[model turn 3, 4324 ms] plain answer
Your brief is ready, and Sodium and Lithium successfully resolved for Minecraft 1.21.1 on Fabric. The catalog pinned 2 mods, meaning it selected exact versions for the pack. Nothing has been installed; conflict checks have not been run.
you: Do Sodium and Lithium conflict with each other? Use the conflict check.
[model turn 4, 4837 ms] tool calls: run_preflight({"environment":"client"})
[model turn 5, 4288 ms] plain answer
The conflict check found no conflicts between the resolved Sodium and Lithium versions and no keybind collisions (overlapping keyboard shortcuts). Nothing has been installed.
you: exit
Ending the session. Nothing was written to your instance unless you explicitly confirmed it.
```

Three different app tools were requested by the model and run by the app (`build_brief`,
`resolve_mods`, `run_preflight`); every fact in the answers came from those tools.

## 3. `quests --describe` through Codex — dry-run (AC-5)

`MPA_LLM_PROVIDER=codex mpa quests --instance ./inst --describe "One chapter called Getting Started
with two quests: first craft a crafting table, then craft a wooden pickaxe that depends on the first.
Reward 5 iron ingots for the pickaxe."` — 8.2 s, exit 0.

stderr:

```text
Drafting from your description with the Codex model… Your messages go to OpenAI through your Codex sign-in (your ChatGPT plan's limits apply).
```

stdout:

```text
Drafting quest content from your description (1 model attempt(s))
─────────────
  ✔ Drafted a valid quest definition. Review it, then it is validated and previewed below:

{
  "chapters": [
    {
      "filename": "getting_started",
      "title": "Getting Started",
      "quests": [
        {
          "key": "crafting_table",
          "title": "Craft a Crafting Table",
          "tasks": [
            {
              "type": "item",
              "item": "minecraft:crafting_table",
              "count": 1
            }
          ]
        },
        {
          "key": "wooden_pickaxe",
          "title": "Craft a Wooden Pickaxe",
          "dependencies": [
            "crafting_table"
          ],
          "tasks": [
            {
              "type": "item",
              "item": "minecraft:wooden_pickaxe",
              "count": 1
            }
          ],
          "rewards": [
            {
              "type": "item",
              "item": "minecraft:iron_ingot",
              "count": 5
            }
          ]
        }
      ]
    }
  ]
}
Quest generation
─────────────
  1 chapter(s), 2 quest(s), 2 task(s), 1 reward(s).

  ✔ Valid. 1 file(s) ready (parse-back checked):
    • config/ftbquests/quests/chapters/getting_started.snbt
Quest write plan
─────────────
  instance: ./inst
    + new       config/ftbquests/quests/chapters/getting_started.snbt

  Dry-run — nothing was written. Add --apply to write (a backup is taken first).
```

`./inst` stayed empty.

## 4. `kubejs --describe` through Codex — dry-run (AC-5)

`MPA_LLM_PROVIDER=codex mpa kubejs --instance ./inst --describe "Add a shapeless recipe: one dirt and
one sand make two coarse dirt."` — 5.4 s, exit 0.

stderr:

```text
Drafting from your description with the Codex model… Your messages go to OpenAI through your Codex sign-in (your ChatGPT plan's limits apply).
```

stdout:

```text
Drafting script content from your description (1 model attempt(s))
─────────────
  ✔ Drafted a valid script definition. Review it, then it is validated and previewed below:

{
  "files": [
    {
      "filename": "coarse-dirt",
      "recipes": [
        {
          "type": "shapeless",
          "output": "minecraft:coarse_dirt",
          "count": 2,
          "ingredients": [
            "minecraft:dirt",
            "minecraft:sand"
          ]
        }
      ]
    }
  ]
}
KubeJS generation
─────────────
  1 file(s), 0 handler(s), 1 recipe(s).

  ✔ Valid. 1 file(s) ready (parse-back checked):
    • kubejs/server_scripts/coarse-dirt.js
KubeJS write plan
─────────────
  instance: ./inst
    + new       kubejs/server_scripts/coarse-dirt.js

  Dry-run — nothing was written. Add --apply to write (a backup is taken first).
```

## 5. Claude Code signed out — the plain message (AC-3; AC-7 pending)

`MPA_LLM_PROVIDER=claude-code mpa assistant` (first line of output; the session then continued in the
existing guided mode without a model):

```text
MPA_LLM_PROVIDER=claude-code but Claude Code is not signed in. To use it, run `claude auth login` and sign in with your Claude account, then try again. Running in deterministic mode.
```

`MPA_LLM_PROVIDER=claude-code mpa quests --instance ./inst --describe "..."` — exit 2:

```text
Describing content needs a language model. MPA_LLM_PROVIDER=claude-code but Claude Code is not signed in. To use it, run `claude auth login` and sign in with your Claude account, then try again. Pass a structured definition with --def instead.
```

The raw signed-out result Claude Code printed for a `-p --output-format json --json-schema …` run with
the adapter's flags (flags accepted; it stopped at authentication) is the fixture in
`src/integration/claude-code/claude-code-chat-model.test.ts`:
`is_error: true`, `result: "Failed to authenticate: OAuth session expired and could not be refreshed"`.

**Pending (AC-7):** a live Claude Code conversation after the owner runs `claude auth login`.

## 6. Sandboxing checks

- Codex tools really off: with the exact flags, asking Codex to run `dir C:\Users` returned
  `{"reply":"NO_TOOLS"}` (it reported no shell tool available), exit 0, 7.4 s.
- After all runs: `0` leftover `mpa-codex-*` / `mpa-claude-*` folders in the OS temp folder; `0` new
  files under Codex's session folder (`--ephemeral`).
- The transcript never appears in the command line (only on stdin) — asserted by the adapter tests.

## 7. Desktop Assistant screen with the real selector (AC-6)

`npm run -s desktop:e2e` on this machine (Codex signed in, no keys): "Assistant says what would leave
the computer before anything is sent" PASS, "Assistant sends nothing until Start" PASS, "a model
session needs the acknowledgement first" PASS. A screenshot of the screen (kept outside the repo)
reads:

```text
Before you start
This conversation can use Codex, an online language model, to understand what you ask.
What leaves this computer if you use it:
  Your messages go to OpenAI through your Codex sign-in (your ChatGPT plan's limits apply).
  Everything you type here, and what the assistant finds out about your pack (...), is sent to Codex.
  Codex uses your own sign-in directly; this app never sees or stores it. Codex is only asked to
  answer here — it is not given your files or allowed to run anything.
  Mod details are looked up on Modrinth, with or without the model.
  Facts about compatibility and conflicts always come from the app's own checks, never from the model.
( ) Use Codex  ( ) Don't use a language model — answer guided questions instead
[ ] I understand what is sent to Codex
[Start with Codex]   Tick the box above first — nothing is sent until you start.
```
