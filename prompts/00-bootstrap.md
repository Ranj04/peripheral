# Prompt 00 — Bootstrap (run this yourself, not via an agent)

This one is human-driven on purpose. The gate at the end decides whether the
whole project is viable, and an agent will be tempted to "fix" a failure by
editing the audio core — the one thing that must not happen.

## Steps

```bash
sw_vers -productVersion          # must be 14.4 or higher. If not, stop.
./scripts/bootstrap.sh
bun run tauri dev
```

Grant Screen Recording and Microphone permissions when macOS prompts.

## The gate

Join a real call — any platform. Speak. Have the other party speak.

**Does the transcript contain the other party's words?**

- **Yes** → the CoreAudio tap works. Proceed to Tracks A, B, C.
- **No, only your own voice** → the far-end capture is failing. Do **not** hand
  this to an agent. Check in order: macOS version ≥14.4, Screen Recording
  permission actually granted (System Settings → Privacy & Security), no other
  app holding an exclusive audio tap, then open an issue upstream.
- **No audio at all** → check Microphone permission and input device selection
  first; that's usually the mundane cause.

## After the gate passes

**1. Check what you are about to commit.** `bootstrap.sh` merges upstream's
ignore rules into the `.gitignore` that ships with this scaffolding, so
`node_modules/` and `src-tauri/target/` should already be excluded. Confirm it
before the first commit — a poisoned initial commit makes every later diff
unreadable:

```bash
git status --short | head -20        # expect source, not dependencies
git status --short | wc -l           # a few dozen, not thousands
git check-ignore -q node_modules && echo "node_modules ignored — good"
```

**2. Commit the scaffolding.**

```bash
git add -A && git commit -m "chore: scaffold Aside on Pluely fork"
```

**3. Record the verify baseline** — on the untouched tree, before any track
starts. Upstream does not pass clippy and ships no tests; this records what was
already broken so the gate blocks on *your* regressions rather than inherited
breakage (ADR-004):

```bash
./scripts/verify.sh --baseline
git add .verify-baseline && git commit -m "chore: record inherited verify baseline"
```

Read the output. Every step it reports as `INHERITED` is a debt you now own
knowingly. If a step you expected to pass is red, find out why now — not
halfway through Track A.

**4. Create the worktrees.**

```bash
git worktree add ../aside-track-a -b track/a-archive
git worktree add ../aside-track-b -b track/b-research
git worktree add ../aside-track-c -b track/c-hardening
```

Then read `docs/04-protocol.md` before launching any agent.
