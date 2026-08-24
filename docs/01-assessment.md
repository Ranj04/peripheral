# Open-source Cluely alternatives — fork assessment for macOS

Assessed 18 Aug 2026 by reading source, not READMEs. Nothing was built or run — findings are static analysis, so treat build-and-run as an unverified step.

Goals being evaluated against:
- **(a)** Meeting copilot — live transcript + Q&A
- **(b)** Screen-aware Q&A
- **(c)** Persistent searchable archive
- **(d)** Live research lookup during a call

---

## Bottom line

There is exactly **one hard problem** in this product category: capturing the *other party's* audio on macOS. Everything else — overlay windows, API calls, prompt plumbing — is ordinary app work an agent will handle fine.

Of six projects, **three actually solved it**, and **two of those three solved it by shipping a prebuilt Swift binary with no source code in the repo.**

**Recommendation: fork Pluely.** It has the only readable, source-included, properly-licensed macOS audio implementation. You build (c) and (d) on top.

---

## The macOS audio question, first

| Project | Far-end audio on macOS | How |
|---|---|---|
| **Pluely** | ✅ Real | CoreAudio process tap via `cidre` crate, in-repo Rust source. macOS 14.2+/14.4+ |
| **Natively** | ✅ Real, best-in-class | CoreAudio tap (14.4+) **with** ScreenCaptureKit fallback (13.0+), in-repo Rust |
| **Glass** | ⚠️ Works, opaque | Prebuilt `SystemAudioDump` Mach-O binary, **no source in repo**. macOS 14.0+ |
| **cheating-daddy** | ⚠️ Works, opaque | Same pattern. Sourceless binary with a stranger's build path baked in. **arm64-only, macOS 15.0+**, unsigned |
| **Open-Cluely** (shubhamshnd) | ❌ **Mic only** | Chromium `chromeMediaSource:'desktop'` audio — Windows/Linux only. Silently throws on macOS |
| **OpenCluely** (TechyCSR) | ❌ **Mic only** | `getUserMedia` mic. No system-audio API anywhere in the codebase |

The last two are disqualified outright: a meeting copilot that can't hear the other person isn't a meeting copilot.

The two "opaque binary" projects should be rejected on supply-chain grounds. cheating-daddy's helper has an unrelated developer's `/Users/…/Desktop/Sound/.build/…` path embedded in it, is unsigned and un-notarized. You'd be running an unauditable binary with system-audio-capture entitlements. Not worth it — and the *pattern* (spawn helper, read raw PCM from stdout) is ~90 lines you could reimplement in Swift in a day if you ever needed it.

---

## Full comparison

| | **Pluely** | **Natively** | **Glass** | **cheating-daddy** |
|---|---|---|---|---|
| Stack | Tauri v2, 5k Rust + 21k TS | Electron + Rust napi, **242k LOC** | Electron, 24k LOC | Electron, 11k LOC |
| License | **GPL-3.0** (real OSI) | ⚠️ **Not open source** — "Personal Use Source License", non-commercial only, IP assignment | GPL-3.0 | GPL-3.0 |
| macOS audio | CoreAudio tap, in source | CoreAudio tap + SCK fallback | Sourceless binary | Sourceless binary, arm64-only |
| STT | Cloud, **batch only** (9 providers) | Cloud streaming (8) **+ local ONNX Whisper** | Cloud streaming (OpenAI/Gemini/Deepgram) + whisper.cpp | Gemini Live (audio direct to model) |
| LLM providers | 8, **config-driven curl templates** | 6, inside a **9,389-line** file | 6, clean factory pattern | Gemini + Groq, if/else |
| **(a)** Meeting copilot | ✅ Exists | ✅ Exists | ✅ Exists (dual-channel, real speaker separation) | ◑ Transcript is transient |
| **(b)** Screen-aware | ✅ Exists (no cost control) | ✅ Exists (good cost control) | ◑ 384px-tall image, shallow | ◑ Auto-capture is dead code |
| **(c)** Archive | ◑ SQLite, **title-only search** | ✅ **Real** sqlite-vec + reranker | ◑ SQLite, search endpoint is a `501` stub | ❌ Flat JSON files |
| **(d)** Research | ❌ None | ◑ Tavily, scoped to company lookup | ❌ None | ◑ Gemini googleSearch, one mode only |
| Last commit | 2026-07-14 | **2026-08-18 (today)** | **2025-10-25 (10 mo stale)** | 2026-07-23 |
| Authors | Solo | Effectively solo (238/305 commits from a bot identity) | 3 core of 18 | Solo |
| Tests / CI | None (CI deleted) | **876 test files, real CI** | None | None |
| Stealth code | ~150-200 LOC, thin | ~2,800 LOC, **woven in** | ~50 LOC, scattered but removable | ~25 LOC, clean |

---

## Per-project notes

**Pluely** — `speaker/macos.rs` is genuinely good engineering: correct tap + aggregate device + ringbuffer + Waker, one justified `unsafe`. The provider registry storing each LLM as a curl template with `{{API_KEY}}` placeholders is a neat, extensible design. Weaknesses are real but fixable: no tests, ~44 `unwrap()`s including in the audio start path, API keys in **plaintext localStorage** (the keychain plugin is registered but never called), full-resolution Retina PNGs base64'd into every vision request with zero downscaling, and three near-duplicate 900-1000 line completion hooks. Also note: the "v1" release commit changed only README/LICENSE/images — the shipped code is still v0.1.9, and the v1 README advertises CLI connectors and built-in OCR that **do not exist in the code**. PostHog telemetry is compiled in despite "no trace" marketing.

**Natively** — technically the most complete thing here by a wide margin, and the only one with real vector RAG (sqlite-vec + bge-reranker), real tests, and real CI. But: the license is **not open source** despite the repo name and README framing (its own README line 908 admits this). Personal use is permitted; forking it into something of your own, or any business use, is not. Contributors assign IP. There's Gumroad/Dodo Payments license-check DRM compiled into the "open" native module, and a hosted `api.natively.software` STT relay. `ipcHandlers.ts` is **13,540 lines**; 39 files exceed 1,000. You could *use* this. You cannot meaningfully *own* it.

**Glass** — the best-organised codebase of the lot (feature folders, repository pattern with SQLite/Firestore adapters, clean provider factory) and the only one with true dual-channel speaker separation plus WASM echo cancellation. But it's been dead ten months, ships a **hardcoded Portkey API key** in `providers/openai.js`, sets `webSecurity: false` on every window, and the promised search is a `501 Not Implemented`. Worth reading for architecture. Not worth adopting.

**Open-Cluely** (shubhamshnd) — beyond the mic-only problem: it binds an **unauthenticated HTTP server to `0.0.0.0:7823`**, exposing your chat, screenshots and LLM to anyone on the same network. It also ships as `appId: com.google.chrome`, productName "Google Chrome (2)", `publisherName: "Google LLC"` — straightforward trademark impersonation. Avoid.

**OpenCluely** (TechyCSR) — mic-only, Gemini-hardcoded, stateless, and sets `app.setName("Terminal ")` to masquerade as a terminal process. Built for proctored interviews; not what you're building.

---

## Recommended path

**Fork Pluely.** You get the hard part (macOS far-end audio, in readable source, GPL-3.0) plus a working overlay, SQLite, and a clean provider abstraction. Roughly 60% of what you want already exists.

### What you'd build

| Work | Effort | Agent-friendly? |
|---|---|---|
| **(c)** Archive search — SQLite FTS5 over transcripts; optionally sqlite-vec for semantic | Small-medium | ✅ Very. Well-trodden ground |
| **(d)** Research lookup — tool-calling loop + web search or an MCP client | Medium | ✅ Very |
| Screenshot cost control — downscale + JPEG instead of full-res PNG | Trivial | ✅ |
| Streaming STT — swap batch for Deepgram/OpenAI Realtime to cut latency | Medium | ✅ |
| Keys → Keychain (plugin already registered, just unwired) | Small | ✅ |
| Anything inside `speaker/macos.rs` | — | ❌ **Don't.** `cidre` is thinly documented and barely present in training data. Treat this file as a working black box |

The single most important rule when driving this with Claude Code or Codex: **the Rust audio core is not where feature work happens.** It works. Leave it alone. All four of your goals live in the TypeScript layer above it.

### Sanity check before committing
1. Confirm your macOS version is **14.4+** — the CoreAudio process tap path requires it.
2. `bun install && bun run tauri dev`, then verify you can capture the far end of a real call. If that fails, nothing else matters.
3. Only then start building.

### The alternative
If you'd rather have the tool than the codebase: **install Natively and use it.** Its personal-use license covers you, it's the most capable, and it's actively developed. You give up ownership, accept DRM in the binary, and can't extend it meaningfully. That's a legitimate trade if the goal is the outcome rather than the project.

---

## Legal notes

- **GPL-3.0** (Pluely, Glass, cheating-daddy) is unrestricted for personal use. Obligations only trigger on distribution — if you ever ship your fork, source must go with it.
- **Natively's license** permits personal non-commercial use only. No business use, no client work, no building a competing product from its architecture.
- **Recording consent** is the real exposure, not licensing. In two-party-consent jurisdictions (CA, WA, IL, PA, FL, MA, most of the EU) capturing the other side of a call without disclosure is a criminal matter. Build the disclosure habit in from day one.
- Don't ship anything under the Cluely name or branding.
