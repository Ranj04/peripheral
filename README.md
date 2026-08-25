# Peripheral

A personal meeting copilot for macOS. It hears both sides of a call, sees what's
on screen, remembers all of it, and can look things up while you're still talking.

**Peripheral** — as in peripheral vision: it sits at the edge of your attention,
catching what you'd otherwise miss.

## Provenance

Peripheral is a modified fork of
**[Pluely](https://github.com/iamsrikanthnani/pluely)** by Srikanth Nani,
licensed GPL-3.0. Pluely solved the genuinely hard problem — capturing the far
end of a call on macOS via a CoreAudio process tap — and this project inherits
that work wholesale. Peripheral is GPL-3.0 for the same reason; the original
licence and upstream README (`docs/UPSTREAM-README.md`) are retained.

See `docs/01-assessment.md` for why Pluely was chosen over five alternatives.

## What's inherited vs. what we build

| | Status |
|---|---|
| macOS far-end audio capture | Inherited, working, **do not touch** |
| Overlay window + hotkeys | Inherited |
| Multi-provider LLM layer | Inherited |
| Screen capture | Inherited (needs cost control) |
| Live transcript + Q&A | Inherited |
| **Searchable archive** | **Track A — build** |
| **In-call research lookup** | **Track B — build** |
| **Hardening** (keychain, cost, streaming STT) | **Track C — build** |

## Run it on your Mac

You have the whole source tree, so you build and sign it locally — there is no
signed binary to download and none is needed. Nothing here contacts a Peripheral
server, because there isn't one.

```bash
bun install
bun run tauri dev            # develop, with hot reload
bun run tauri build          # produces Peripheral.app and a .dmg
```

`tauri build` writes to `src-tauri/target/release/bundle/` (or to
`$CARGO_TARGET_DIR` if you set one — see ADR-019).

**What you need**

- macOS **14.4 or newer**. Not negotiable: system-audio capture uses the
  CoreAudio process tap, which does not exist below 14.4.
- Rust (stable), [Bun](https://bun.sh), and Xcode Command Line Tools
  (`xcode-select --install`)
- An API key for whichever LLM provider you want. Peripheral is BYOK and ships
  with no keys. Add yours in **App Settings → AI providers**; they are stored in
  the macOS Keychain, not in plaintext.

**First launch.** macOS will ask for **Microphone** and **Screen Recording**
permission. Screen Recording is what the far-end audio tap needs — deny it and
you will only ever hear yourself. The build is ad-hoc signed (your own machine
built it), so the first launch may need right-click → Open.

**The first thing to check.** Join a real call with another person and confirm
their words appear in the transcript. If only your own voice shows up, the tap
is not working and nothing else about this app matters. Diagnose in this order:
macOS ≥ 14.4, Screen Recording actually granted in System Settings → Privacy &
Security, and no other app holding an exclusive audio tap.

**Disk.** A full Rust build directory runs to several GB and is never pruned
automatically — deleting `src-tauri/target/` is always safe and costs one
rebuild.

## Working on the fork itself

```bash
./scripts/bootstrap.sh     # only for setting the fork up from upstream
./scripts/verify.sh        # the gate: typecheck, tests, clippy, audio fence
```

Contributing to the build process additionally needs Claude Code v2.1.170+ (for
Fable 5) and the Codex CLI — see **How this project is built** below.

## How this project is built

Two models build it in parallel and review each other's work. Claude Code
(Fable 5) and Codex CLI (gpt-5.6-sol) alternate builder/reviewer roles per
track; an Opus 5 orchestrator adjudicates disagreements. The rules are in
**`docs/04-protocol.md`** — read it before running anything in `prompts/`.

## Scope

In scope: a personal copilot for calls you are party to.

Out of scope: anything whose purpose is defeating proctoring or interview
integrity checks. The content-protection flags inherited from Pluely stay as
they are — they're what make any overlay usable during a screen share — but we
don't extend them, and no feature is justified on "undetectability" grounds.

Recording consent is on you: in two-party-consent jurisdictions (CA, WA, IL, PA,
FL, MA, most of the EU) capturing the far end without disclosure is a criminal
matter, not a ToS problem.

## Renaming

The tree-wide rename to Peripheral landed with Track D (ADR-017): identifier
`com.ranjivj.peripheral`, database `peripheral.db`, and the sweep across
`src/` and `src-tauri/`. The name now lives in `package.json:name`,
`src-tauri/tauri.conf.json` (`productName`, `identifier`),
`src-tauri/Cargo.toml` (`name`, `lib.name`), plus UI strings; change it with
a supervised sweep, not a blind find-and-replace — the upstream attribution
here and in `LICENSE`/`docs/UPSTREAM-README.md` must survive any rename.
