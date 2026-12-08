# SuperDoc App Integration Playbook journal

## Where we are

We’re developing one customer-facing skill that helps coding agents implement SuperDoc workflows in both new and existing applications. The work grew out of the demo bot idea and now focuses on helping developers carry a workflow from a reference demo into their own app.

The first milestone is to recreate the [canonical agentic collaboration demo](../canonical-collaboration-demo/README.md) from a prompt and measure how closely independent builds match it. We completed 40 qualifying builds across four experiments. The four-behavior comparison produced the first 22/22 build. Each prompt reached at least 20/22 in one of five trials. Start with the [worktree instructions](../AGENTS.md) and [next milestone](#next-milestone) when resuming.

## Journal

### 2026-11-26 — Set up the project

- Created `app-integration-playbook` from `main` at `437aca3` in a dedicated worktree. Started this journal from the November 26 planning handoff, `superdoc_app_integration_playbook_handoff.md`.
- Agreed to maintain one shared skill. Start with a minimal app for a controlled baseline, then test the same workflow in an existing app and check that its existing functionality still works.
- Identified the canonical demo as a candidate reference. Its [customer integration guide](../canonical-collaboration-demo/docs/customer-integration.md) already shows how to add reference tools to an existing app and agent. We haven’t selected that workflow yet.
- Agreed to evaluate Codex and Claude Code separately using the same skill version, workflow, and acceptance tests. The customer-facing skill can use the demo’s editing harness as reference material while any decision to package that harness remains open.
- Recorded two hypotheses for testing. Access to the reference demo may improve pass rates and reduce interventions. The demo may also offer a useful loading-performance baseline once we compare identical documents under comparable conditions. The customer’s loading anecdote involved different documents and leaves that comparison open.

### 2026-11-29 — Chose the reference and proposed the first experiment

- Selected the full canonical agentic collaboration demo as the initial reproduction target. The frozen reference revision for this proposal is `437aca3`. Existing-app integration remains a later experiment.
- Inventoried 23 top-level Playwright test declarations and 19 server agent tests. The browser tests cover private chats, presence, selection and cursor edits, attachments, voice, and composer behavior with a scripted model. The server tests exercise agent policy and tool handling. This inventory found no live-model agent evaluation suite for the demo. No tests or generation trials ran during this planning step.
- Confirmed all three proposed builder models and their reasoning settings in the local Codex model catalog before running connectivity and isolation checks.

#### Proposed run matrix

Each pass is one fresh Codex CLI session on an identical blank starting workspace. Run the five configurations in two blocks, with each configuration appearing once per block. Start with Sol at medium reasoning as the first scored run. If the evaluator fails for an infrastructure reason, repair it and rerun that slot. Build or product failures count as results.

| Builder model | Reasoning | Fresh passes |
| --- | --- | ---: |
| GPT-6 Luna (`gpt-6-luna`) | Low | 2 |
| GPT-6.2 Sol (`gpt-6.2-sol`) | Low | 2 |
| GPT-6.2 Sol (`gpt-6.2-sol`) | Medium | 2 |
| GPT-6.2 Sol (`gpt-6.2-sol`) | High | 2 |
| GPT-6.2 Astra (`gpt-6.2-astra`) | High | 2 |
| **Total** | | **10** |

Sol gives us a comparison across reasoning levels within one model. Luna and Astra show how a faster model and a higher-capability model compare with Sol at matching reasoning levels. Two passes per setting give us an initial signal. The builder model varies across runs. The document agent model and reasoning stay fixed for the behavioral evaluations, using the canonical `gpt-5.5` medium setup.

#### Evaluation protocol

1. Run the existing browser and server tests on the reference. Identify coverage gaps and retain externally observable cases for document creation and DOCX round trips, collaborative edits and private chats, presence, direct and tracked edits, selection and cursor placement, attachments, and voice. Capture screenshots at fixed viewport sizes and define visual checks for the editor and composer.
2. Add live-model evaluations that verify document state and chat behavior across multiple turns. Include insertion at “here,” formatting the last edited passage, remembering a passage without changing the document, and chat-only analysis. Run the same browser checks and agent evals against the reference and each build. Where existing tests rely on private helpers or a specific tool-call sequence, keep those tests for the reference and express the same user-facing behaviors in a portable test.
3. Explore the reference by using it, then write and freeze one self-contained prompt covering the UI, interactions, and expected behavior. The first round uses no documentation or source links. Give every builder the same prompt, tools, and a proposed 60-minute build budget.
4. Verify isolation before the first pass. Give each builder a fresh session and filesystem with access to published dependencies through the package registry. Block access to SuperDoc repositories, documentation, prior runs, and evaluator files. Keep reference screenshots and tests on the evaluator side.
5. Record per-run model and reasoning, prompt and suite revisions, elapsed time, interventions, browser and agent pass counts, failed critical checks, visual differences, and artifact locations. Report how many builds passed **every critical check** alongside the individual scores. Keep prompt revisions in later rounds so these 10 runs can be compared directly.

### 2026-11-29 — Added live document-agent evaluations

- Added 11 [live scenarios](../canonical-collaboration-demo/tests/live-agent.eval.mjs) against the canonical demo’s room, job, and export APIs with `gpt-5.5` at medium reasoning. Each scenario gets a fresh room and private chat. The evaluator checks exported Word text, formatting, and tracked revisions alongside the agent’s replies.
- Covered writing in a blank document, cursor insertion and multi-turn clause memory, selection of one of two identical passages, tracked insertion, chat-only drafting and later placement, future formatting rules, attachment comparison, image description and embedding, tracked footer edits, relative table edits, and reusable prompts.
- Documented [how to run the evals](../canonical-collaboration-demo/README.md#live-agent-evaluations). The suite runs separately from the scripted tests. It can start a local backend or point at a compatible one for later reproductions.
- The first complete run of the finalized suite passed **10 of 11** scenarios with GPT-5.5 medium in 111 seconds. The raw TAP log is `canonical-collaboration-demo/artifacts/live-agent-2026-11-29-final.tap` in this worktree. All 25 Playwright cases, including parameterized attachment cases, and all 88 server tests passed.
- Reproduced a selection gap in the live agent. When the user highlights the second of two identical passages, the agent asks which occurrence to edit despite the captured range. The current harness passes the model the selected text and uses the range for memory and discussion, leaving the ordinary edit without a way to resolve the duplicate. The eval retains the expected edit.

### 2026-11-29 — Started the two-pass pilot

- Explored the running reference at a 1440×960 viewport. Exercised room replacement, peer editing, the attachment menu, private chat, and a live edit from one agent that appeared for both people. Captured reference screens in `canonical-collaboration-demo/artifacts/build-pilot/reference/`.
- Froze the [recreation prompt](canonical-collab-pilot-prompt.md) at SHA-256 `33eef40d4e336659b9f888cdfd336b8e967d4fc00bd16823d4c4431963ef67f1`. It is self-contained and links to no documentation or source. The run budget is 60 minutes per build, with five configurations in each of two blocks.
- Confirmed Codex CLI 0.170.0 with each proposed model and verified the sandbox blocked access to the repo, credentials, direct internet, the hosted SuperDoc docs, and GitHub. The npm registry remained available through the sandbox proxy. Builders could inspect published packages, including their bundled READMEs and types. Each trial gets its own workspace, package cache, and Codex session. Hosted search, apps, plugins, and subagents are disabled. Local HTTP binding is reserved for scoring, so builders can verify compilation and offline behavior during generation.
- Added the [portable browser suite](browser-parity.eval.mjs) and retained the [11 live agent cases](../canonical-collaboration-demo/tests/live-agent.eval.mjs) for every startable app. Browser checks use visible controls, room APIs, and DOCX output. The original's 25 internal Playwright cases and 88 server tests remain separate baseline checks. Candidate app servers get only an evaluator credential for a local proxy pinned to GPT-5.5 medium.
- The [builder runner](run-pilot-builds.py) and [scorer](score-pilot-builds.py) write per-run receipts, tool events, build/server logs, TAP, and screenshots under `canonical-collaboration-demo/artifacts/build-pilot/`. Score against all 22 portable cases. Also report reference parity separately because the original has the known selection failure.
- A follow-up canary found that Codex's minimal filesystem profile still allowed reads in shared `/private/tmp`. The first block is exploratory and excluded from the matrix. Added explicit denials for `/tmp` and `/private/tmp` with narrower permissions for each run's own workspace and runtime. Rechecked npm installation, Codex writes, and blocked reads of a sibling workspace, credentials, evaluator screenshots, the original source, and hosted documentation. Restarted all 10 runs with the identical frozen prompt. The qualifying receipts are in `builders-strict/`; the exploratory receipts stay in `builders/`.
- Refined the evaluator before scoring the qualifying runs. Run logs flow through pipes so Node can start in the filesystem sandbox. Each app can use an assigned private collaboration port while the browser uses the app origin. Browser tests tolerate decorative glyphs on otherwise matching control labels and evaluate independently of the New document control. The original passed all 11 browser cases and 10 of 11 live cases again.
- macOS power logs showed repeated idle sleep during the live scoring of runs 01 and 08. One recorded sleep began at 17:54:14 EST, within a second of the last server log for run 01. Kept the Mac awake for the rest of the experiment with temporary `caffeinate` assertions and retried eight affected live cases against the same builds. Preserved the original TAP and the separate retry receipts.

### 2026-11-29 — Completed the two-pass pilot

All ten qualifying builds passed clean installation, production compilation, and HTTP startup. None passed all 22 checks or all 21 checks the original passed. The reference scored **11/11 browser and 10/11 live**. The top combined score was **16/22**, reached by two builds with different strengths. Every row used a fresh session with the same prompt and zero edits to the generated code by the evaluator.

| Run | Builder | Reasoning | Build time | Browser / 11 | Live / 11 | Total / 22 |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 01 | GPT-6.2 Sol | Medium | 16:22 | 2 | 10 | 12 |
| 02 | GPT-6 Luna | Low | 6:43 | 1 | 0 | 1 |
| 03 | GPT-6.2 Sol | Low | 13:32 | 1 | 0 | 1 |
| 04 | GPT-6.2 Sol | High | 19:18 | 3 | 0 | 3 |
| 05 | GPT-6.2 Astra | High | 31:42 | 8 | 8 | 16 |
| 06 | GPT-6 Luna | Low | 7:27 | 1 | 0 | 1 |
| 07 | GPT-6.2 Sol | Low | 11:54 | 5 | 11 | 16 |
| 08 | GPT-6.2 Sol | High | 19:26 | 3 | 7 | 10 |
| 09 | GPT-6.2 Astra | High | 33:11 | 4 | 0 | 4 |
| 10 | GPT-6.2 Sol | Medium | 21:20 | 2 | 0 | 2 |

- **Best agent behavior was run 07.** It passed all 11 live cases, including duplicate selection, which the reference missed. The implementation verifies the captured range against the live paragraph and passes that exact range to document tools. Its browser suite passed five cases, including DOCX upload/export, shared edits, and the private-agent-to-shared-document flow.
- **Best browser result was run 05.** It passed eight of 11 browser checks. Its three live misses were image embedding, a table-edit operation limit, and a reusable prompt that omitted the explicit bold formatting instruction.
- **Room and document contracts blocked several live suites.** Runs 03, 04, 09, and 10 returned `404` when asked to create a blank document in a fresh room. Run 02 could start jobs but returned no native paragraph address to several fixtures. Run 06 lacked usable DOCX export and server-side native dispatch for the fixtures. A `0/11` here can mean fixture setup failed before an agent turn.
- **The UI tests caught differences beyond layout.** None passed the attachment-menu or references-toolbar scenarios. Some differences were in accessible labels or control structure. The [browser evaluator](browser-parity.eval.mjs) records the exact checks. The screenshot grid shows which apps displayed a document and where an initial check stopped.
- **Preserved the sleep retries separately.** Run 01 went from 6 to 10 live passes after all four retried cases passed. It still failed the chat-only scenario because its initial document export returned `500`. Run 08 went from 6 to 7 after the table case passed. The other three retried cases failed on behavior. Only the original failures affected by sleep or transport were retried.
- The results, full case outcomes, screenshots, and generated source archives are under `canonical-collaboration-demo/artifacts/build-pilot/`. Open `results.json` for the scored matrix and `browser-comparison.png` for the visual comparison. Each `builders-strict/<run>/` has the run receipt, tool events, original TAP, `source.tar.gz`, and retry TAP where applicable.

### 2026-11-29 — Started the fresh-room prompt comparison

- Run five pairs of fresh GPT‑6.2 Sol sessions at medium reasoning with a 60-minute builder budget. Within each pair, one receives `x` and one receives `x+c`. The order is set by seed `20261129`. The draft hashes are `33eef40d4e336659b9f888cdfd336b8e967d4fc00bd16823d4c4431963ef67f1` for `x` and `398b7b67c4a5ed9462150d6dd44daa28b1cc0557f1ce689dd2c2f8da7c0bf009` for `x+c`.
- The [only added paragraph](fresh-room-contract.md) specifies first-request creation of a fresh room, the top-level metadata, and immediate blank DOCX export. The original prompt already invites smoke checks when feasible. Requiring builders to run and fix a smoke test remains a separate experiment.
- The hypothesis is that making this contract explicit will let more generated apps create a document in a fresh room and reach the first model turn. A [held-out fresh-room check](fresh-room.eval.mjs) records document readiness, a matching request forwarded to GPT‑5.5 medium, and a reply if one arrives. The original 22 browser and live checks remain the secondary outcome.
- Both arms use the prior qualifying pilot's filesystem and registry isolation. A preflight showed that the Codex setting for local binding also exposes unrelated loopback services. The builder sandbox therefore retains the same local binding restriction for both arms. The independent evaluator starts the app on isolated ports. Temporary `caffeinate` holds protect generation and scoring from idle sleep.
- The canonical demo passed the new check. It created and exported a fresh blank DOCX, forwarded one matching GPT‑5.5 request, returned `READY`, and left the document unchanged. The first eight builder sessions are underway and the remaining pair is queued.
- All ten sessions have now started. The first two original-prompt builds to reach the check, runs 03 and 05, returned `404` and required initialization. The first `x+c` build to reach it, run 01, created and exported the DOCX and returned `READY`. The remaining cases and full comparison are still in progress.
- At the next checkpoint, all four scored `x` builds had failed fresh-room creation. Three scored `x+c` builds had created and exported the document, forwarded a GPT‑5.5 request, and completed the reply. A fourth `x+c` build reached its creation logic and returned `500` after waiting for room storage synchronization. The final pair is still building.
- Exact prompt bytes, run receipts, and test evidence are kept under `canonical-collaboration-demo/artifacts/fresh-room-ab-20261129/`.

### 2026-11-29 — Completed the fresh-room prompt comparison

All ten builders finished and all ten apps passed a clean install, build, and HTTP startup. Adding the fresh-room contract moved the primary outcome from **0/5 to 3/5**. Each of those three apps exported a blank DOCX, sent the matching prompt to GPT‑5.5 at medium reasoning, and returned an agent reply. Every `x` app returned `404` and required initialization. The two remaining `x+c` apps attempted creation and returned `500` after room storage synchronization timed out.

| Measure | `x` | `x+c` |
| --- | ---: | ---: |
| Fresh blank DOCX and live model turn | 0/5 | 3/5 |
| Average browser score | 4.2/11 | 3.4/11 |
| Average live-agent score | 0.0/11 | 6.0/11 |
| Average overall | 4.2/22 | 9.4/22 |

| Pair | `x` run | Browser + live | `x+c` run | Browser + live | Overall change |
| --- | --- | ---: | --- | ---: | ---: |
| 1 | 02 | 4 + 0 | 01 | 8 + 10 | +14 |
| 2 | 03 | 3 + 0 | 04 | 7 + 10 | +14 |
| 3 | 05 | 4 + 0 | 06 | 0 + 10 | +6 |
| 4 | 08 | 4 + 0 | 07 | 2 + 0 | −2 |
| 5 | 10 | 6 + 0 | 09 | 0 + 0 | −6 |

- The gains came from opening the live-agent path. Each `x+c` build that cleared the fresh-room check passed 10 of 11 live evals. Browser parity averaged 0.8 fewer passes in that arm. This comparison supports the fresh-room hypothesis for GPT‑6.2 Sol at medium reasoning. Five runs per arm leave the effect size and transfer to other settings open.
- The single added contract changed the failure mode on the two remaining builds, from requiring initialization to attempting creation and timing out on synchronization. Both arms had the same evaluator, builder sandbox, and opportunity for offline smoke checks. No generated source was changed during scoring.
- The aggregate `results.json`, exact prompts, and per-run `fresh-room.tap`, browser and live TAP, screenshots, and source archives are in `canonical-collaboration-demo/artifacts/fresh-room-ab-20261129/`. The base prompt matched the pilot hash, and all ten Codex thread IDs were distinct.

### 2026-11-30 — Reviewed browser failures to identify prompt refinements

- In the fresh-room comparison, the attachment menu and References switch each passed **0/10** times. Nine attachment cases stopped at the expected accessible group named `Attachment type`. Seven References cases stopped at the expected toolbar named `References toolbar`. The prompt omitted both names. Generated run 01 had working file-picker handlers and a References popup, which explains why a failed check can coexist with some working feature behavior.
- The composer case passed **2/10** times. Seven failures reached the end of the multiline check with the expected draft text still present and **Send** disabled. The prompt specified Shift+Enter but left the ready-and-idle Send state implicit. The default-room case passed **3/10**. New document, DOCX upload/export, two-browser editing, and private chat with shared edits passed **4/10** each. Several stopped at the sample filename or new-document controls before exercising the workflow.
- Proposed a narrow browser-contract addition after `x+c`. Specify the attachment group and picker, the References toolbar and return control, and the ready-and-idle composer behavior. Measure those three checks with the same evaluator. Keep browser bootstrap sequencing as a separate prompt change. That change would make opening the sample in a fresh browser, joining the same room from a second session, replacing the document, and round-tripping edits the first implementation steps.

### 2026-11-30 — Started the browser interaction prompt comparison

- Run five pairs of fresh GPT‑6.2 Sol sessions at medium reasoning, with a 60-minute builder budget and the same filesystem, registry, and localhost settings for both arms. One session in each pair gets `x+c` and the other gets `x+k`. Both controllers hold temporary `caffeinate` assertions while running.
- Verified `x+c` matches the control from the fresh-room experiment byte-for-byte. Its SHA-256 is `398b7b67c4a5ed9462150d6dd44daa28b1cc0557f1ce689dd2c2f8da7c0bf009`. In `x+k`, `k` includes `c` plus the [three browser clauses](browser-interaction-contract.md). The new hash is `ad80a715596d6f803ae11d80f45216475790aa506406120af0ad0c85e98f239c`. The rest of the prompt, including build order, is identical.
- The hypothesis is that explicit attachment, References, and composer behavior will improve the pass count for those three [browser scenarios](browser-parity.eval.mjs). Report each case and the average out of three per arm. The earlier comparison had 0/10 passes on each control menu and 2/10 on composer. The original reference passed all three with the same evaluator. Whole browser and live-agent scores and fresh-room completion remain secondary measures.
- All ten builders have started. The first available `x+k` browser result, run 07, passed attachments and References and missed the composer case. Its full browser score was 4/11. The live suite and remaining browser runs were still in progress at this checkpoint.
- The first three available `x+k` browser results, runs 01, 04, and 07, all passed attachments and References. Each preserved the multiline draft and stopped at the enabled state of **Send**. The first two `x+c` results passed one composer case between them and had no passes on either menu. These are interim counts.
- Replayed the composer failure in those three `x+k` apps as a separate timing diagnostic. The scored assertion reproduced 60–115 ms after navigation, before `/initialize` reported an available agent at 432–1,012 ms. Runs 01 and 04 enabled **Send** and kept the draft once initialization completed. Run 07 cleared the early draft on initial generation assignment, then enabled **Send** after the text was entered again. Stored the timing logs separately and retained the official scores.
- Exact prompts, receipts, and results are kept under `canonical-collaboration-demo/artifacts/browser-contract-ab-20261130/`.

### 2026-11-30 — Completed the browser interaction prompt comparison

All ten apps installed, built, and started. `x+k` passed more targeted checks and more browser checks overall in **all five pairs**. Every `x+k` build passed attachments and References. The composer clause had no pass in the treatment arm, and every treatment build reached the final **Send** assertion with the expected multiline draft.

| Measure | `x+c` | `x+k` |
| --- | ---: | ---: |
| Attachment picker and filename preview | 0/5 | 5/5 |
| References toolbar and return to Home | 0/5 | 5/5 |
| Multiline composer and ready Send | 1/5 | 0/5 |
| Average targeted score | 0.2/3 | 2.0/3 |
| Average full browser score | 2.0/11 | 5.4/11 |
| Average live-agent score | 2.0/11 | 3.8/11 |
| Average combined score | 4.0/22 | 9.2/22 |
| Fresh room through first live model request | 1/5 | 3/5 |

| Pair | `x+c` run | Target / browser / live | `x+k` run | Target / browser / live |
| --- | --- | ---: | --- | ---: |
| 1 | 02 | 1 / 5 / 10 | 01 | 2 / 6 / 0 |
| 2 | 03 | 0 / 1 / 0 | 04 | 2 / 9 / 9 |
| 3 | 05 | 0 / 2 / 0 | 06 | 2 / 4 / 0 |
| 4 | 08 | 0 / 1 / 0 | 07 | 2 / 4 / 10 |
| 5 | 10 | 0 / 1 / 0 | 09 | 2 / 4 / 0 |

- The results support retaining the attachment and References clauses for this workflow. Treat the fresh-room and live-agent deltas as secondary observations from five builds per arm. The original browser evaluator and full test suite stayed fixed, and all ten builder sessions were distinct.
- The composer timing probes identify two observable startup behaviors for a follow-up. Check the enabled state once the app reports the agent ready. Independently check that typing during initialization survives the transition to the ready room. The first isolates the Send rule and the second captures the draft-loss regression in run 07.
- Full results are in `canonical-collaboration-demo/artifacts/browser-contract-ab-20261130/results.json`. The same directory retains the exact prompts, per-run TAP, screenshots, source archives, and separate composer timing logs. The generated apps were scored without edits by the evaluator.

### 2026-12-07 — Started the four-behavior comparison

- Launched five pairs of fresh GPT-6.2 Sol medium sessions. The control is the archived `x+k`; the variant adds the four behavior clauses. Verified both prompt hashes and the paired assignments. The builder uses Codex CLI 0.170.0 and Node 22.23.5, with the existing isolated workspace and registry-only settings.
- Started the independent scorer with the original 11 browser and 11 live-agent checks plus the separate fresh-room diagnostic. Chromium launched successfully. The scorer grades builds as they finish. Raw prompts, builder receipts, and scores are saved under `canonical-collaboration-demo/artifacts/four-behavior-ab-20261207/`.
- Early checkpoint: all five active builders had produced workspace files. The evaluator's GPT-5.5 model lookup succeeded. No build had finished, so there were no scores yet.
- At 20:07 ET, all five active builders had recorded a successful local production build. Each session was still active. Clean installation, startup, and the independent behavior checks were still pending.
- At 20:10 ET, the first two scored controls landed at 19/22 (9 browser, 10 live) and 4/22 (4 browser, 0 live). The 19-point build completed a fresh room and passed tracked footer and greeting copy. The 4-point build failed the fresh-room diagnostic before a live model request. No revised build had a final score yet.
- At 20:12 ET, revised run 04 passed all 11 browser checks. Its separate fresh-room probe received HTTP 503 while the app was starting. The live suite was still running.
- At 20:14 ET, run 04 finished at 22/22, including all four targeted behaviors, independent shared editing, and DOCX round-trip. The first three controls scored 19/22, 4/22, and 3/22. All ten sessions had started; only one revised build had a final score, so repeatability was still open.
- At 20:15 ET, the first five builds had been scored. Revised run 01 finished at 14/22 (7 browser, 7 live), passed all four targeted checks, and completed the fresh-room diagnostic. It missed independent shared editing and DOCX round-trip. The five remaining builders were active.
- At 20:25 ET, revised run 07 scored 3/22 after fresh-room storage synchronization timed out. Revised run 06 completed the fresh-room diagnostic and scored 4/11 in the browser; its live suite was in progress. Six builds had final scores.
- At 20:29 ET, eight builds had final scores. Revised run 06 finished at 5/22 despite passing the fresh-room diagnostic. Control run 08 finished at 4/22 after its fresh-room probe failed. The final revised build passed the fresh-room probe and its live suite was in progress.
- At 20:34 ET, all ten builders had exited successfully and nine apps had final scores. The final revised build scored 7/22, putting that arm at a 10.2/22 mean with one build at 20 or above. The final control passed the fresh-room probe and 10/11 browser checks; its live suite was still running.

#### Trial setup

Compare the tested `x+k` prompt with `x+k` plus the [four behavior refinements](behavior-refinement-contract.md). They cover the failures in the 18/22 build: composer readiness, copy on the initial greeting, tracked changes in the footer, and full source content in reusable prompts. Pass the fresh-room, browser, and behavior contracts together to the [builder](run-pilot-builds.py) for five pairs at GPT-6.2 Sol medium. A local check confirmed the control matches its archived prompt byte for byte and the variant adds only the four clauses. The control SHA-256 is `ad80a715596d6f803ae11d80f45216475790aa506406120af0ad0c85e98f239c`. The variant SHA-256 is `7f0e5069055d865ed123224df7d263463fd7623f481d46207e4cbd5ec030c624`.

Use the original 22 checks for both arms. Report the four targeted outcomes, each combined score, and how many builds reach 20/22 and 21/22. Check that a high-scoring build passes footer scoping, shared editing, and DOCX round-trip. Keep browser-first build order and any evaluator revision for Send readiness or draft preservation during initialization as separate experiments.

### 2026-12-07 — Completed the four-behavior comparison

All ten apps installed, built, started, and ran all 22 checks without skips or cancellations. The revised prompt reached **22/22** once. The fresh control reached **20/22** once. The revision improved all four targeted pass counts. Overall scores averaged **10.2/22 vs. 10.0/22**, and the revision won two of five pairs.

| Measure | Control | Four-behavior revision |
| --- | ---: | ---: |
| Average browser score | 6.0/11 | 5.6/11 |
| Average live-agent score | 4.0/11 | 4.6/11 |
| Average combined score | 10.0/22 | 10.2/22 |
| Best build | 20/22 | 22/22 |
| Builds at 20/22 or higher | 1/5 | 1/5 |
| Builds at 21/22 or higher | 0/5 | 1/5 |
| Composer | 1/5 | 2/5 |
| Greeting copy | 3/5 | 4/5 |
| Tracked footer | 1/5 | 3/5 |
| Reusable prompt | 1/5 | 2/5 |
| Shared editing | 2/5 | 1/5 |
| DOCX round-trip | 2/5 | 1/5 |
| Separate fresh-room probe reached an agent reply | 2/5 | 3/5 |

| Pair | Control | Four-behavior revision | Change |
| --- | ---: | ---: | ---: |
| 1 | Run 02: 19 | Run 01: 14 | -5 |
| 2 | Run 03: 4 | Run 04: 22 | +18 |
| 3 | Run 05: 3 | Run 06: 5 | +2 |
| 4 | Run 08: 4 | Run 07: 3 | -1 |
| 5 | Run 10: 20 | Run 09: 7 | -13 |

- Run 04 passed the frozen suite, including shared editing, DOCX round-trip, and tracked footer. The separate fresh-room probe received HTTP 503 during startup. Run 10, the 20/22 control, missed greeting copy and tracked footer.
- All apps installed SuperDoc 2.35.0 and the React wrapper 2.30.0. Control run 02 independently selected SDK 2.35.0. The other nine selected SDK 2.32.0, including the 22/22 revision and the 20/22 control. The evaluator graded the generated apps without editing their source.
- The trial shows a useful signal for the four behaviors as a bundle, especially tracked footer. It establishes that the revision can reach 22/22. Repeatable scores of 20 or higher remain unproven.
- The [aggregate results](../canonical-collaboration-demo/artifacts/four-behavior-ab-20261207/results.json) record pair and per-run results. The artifact directory also retains exact prompts, TAP logs, screenshots, and a source archive for run 04.

## Next milestone

Retain the four-behavior prompt as an evaluated candidate. Test browser-first build order in a separate comparison, with emphasis on fresh-room startup, shared editing, and DOCX round-trip. Keep the original 22 checks and measure how many fresh builds reach 20 or higher.

## Open questions

- Which existing app should we use for the later adaptation experiment?
- Which reference materials make a measurable difference, and which supported APIs should the public skill teach?
- Where should customers discover the skill, and who should maintain it as SuperDoc changes?

## Recording milestones

Add a dated entry when we make a decision, revise a hypothesis, or finish an experiment. Record what changed, why, what the evidence showed, and what comes next. Link the relevant commit, PR, spec, test, or results so another session can pick up the work. If a decision changes, add a new entry that points back to the original.

For experiment entries, include the run ID, starting repo and revision, agent and model, skill version, materials provided, elapsed time, and human interventions. Link the results and record whether **all critical checks passed**, which checks failed, and any existing-app regressions. For performance runs, also record the document fixtures and environment.
