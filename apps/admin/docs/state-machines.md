# Crew state machines

This is a catalogue of the state machines in the admin crew: the `CrewRoom` Durable Object (`worker/crew/`), the Flue agents (`.flue/`) and the admin front end (`src/`). Each section describes a machine as it works now: its states, its transitions with the code that causes them, its guards, and where the state is stored.

Each section ends with **Ideal**, a checklist of how the machine should behave, in the same form as the main app's catalogue:

- A checked item holds today. It names what holds it.
- An unchecked item is a known gap. It says what happens today instead.
- An item that starts with "Decide" is an open question, not a known fault.

The gaps were found by reading the code on 2026-11-29, not by running it, so check one before you fix it. When a change closes a gap, tick its box in the same PR.

The main app's catalogue is `docs/state-machines.md` at the repository root. Read `docs/architecture.md` first for what a room, a seat and a run are.

References name a file and a symbol rather than a line, because lines move. Paths are relative to `apps/admin/`.

## Summary

| Machine                                                                  | Now                                                      | Ideal                                                  | Enforced by                     |
| ------------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------ | ------------------------------- |
| [1. Room schema version](#1-room-schema-version)                         | A version number, and steps that should be safe to rerun | Each step runs once, and a rerun cannot brick the room | Checks inside each step         |
| [2. Agent status](#2-agent-status)                                       | Derived from open runs and thread runs                   | An agent never stays "working" after its run ends      | Nothing                         |
| [3. Run log and run steps](#3-run-log-and-run-steps)                     | `working`, `done` or `failed`, closed by a settle event  | Every run closes, with its steps                       | `open()` closes earlier runs    |
| [4. Message routing (CLEF)](#4-message-routing-clef)                     | A rule, then the model, then the admin's correction      | A stacked message always reaches someone               | Rules in `classify`             |
| [5. Wake budget and room turns](#5-wake-budget-and-room-turns)           | Wakes per hour, and room turns in a row                  | An agent knows when its mention woke nobody            | `takeAgentWake`, `roomTurnLeft` |
| [6. Side-threads](#6-side-threads)                                       | Open → closed, with a reply limit                        | A thread ends even when nobody replies                 | `planReply`                     |
| [7. Cards](#7-cards)                                                     | Open → answered                                          | A card files at most one issue                         | 409 on a second answer          |
| [8. Charter entries](#8-charter-entries)                                 | Proposed, kept, dropped                                  | One decision per entry                                 | Rules in `charter.ts`           |
| [9. Flow steps](#9-flow-steps)                                           | Approve, redo and expand, inside the card JSON           | A request never waits forever                          | `sketchTargetError`             |
| [10. Paintings](#10-paintings)                                           | Reserved → posted                                        | (as designed)                                          | The hourly limit                |
| [11. Weekly cycle and meeting](#11-weekly-cycle-and-meeting)             | Brief → meeting → closed, derived from three places      | The meeting has one status, and each step checks it    | Partly                          |
| [12. Documents](#12-documents)                                           | Optimistic revisions                                     | (as designed)                                          | 404 and 409 checks              |
| [13. Workspace items](#13-workspace-items)                               | To-dos, open items, admin changes, a read cursor         | (as designed)                                          | Guards in SQL                   |
| [14. GitHub log and deploys](#14-github-log-and-deploys)                 | Items and deploy ticks from webhooks                     | Every build is eventually seen live or failed          | Ordering and duplicate checks   |
| [15. Feedback triage](#15-feedback-triage)                               | Untriaged → offered → triaged                            | One triage run at a time, logged like any other        | Offered before triaged          |
| [16. Agent runs and the hourly cron](#16-agent-runs-and-the-hourly-cron) | Dispatch → Flue submission → settle event                | A lost event or a failed dispatch is noticed           | Durable steps, write limits     |
| [17. Front end](#17-front-end)                                           | Socket, optimistic send, dictation, playback             | One recorder at a time                                 | Nothing                         |

---

## 1. Room schema version

**Storage.** The `schema_version` table in the room's SQLite. The `migrations` list in the `CrewRoom` constructor (`worker/crew/room.ts`) runs from `migrateToRooms` to `addGithubLines`.

**Transitions.** The constructor reads the version, runs `migrations.slice(version)`, then writes the length of the list. Each step should be safe to run twice, and most check `tableColumns()` or `sqlite_master` first. `onStart` cleans synced state left in an old shape.

The Durable Object class migrations are separate: the tags in `wrangler.jsonc`.

**Ideal.**

- [x] Most steps are safe to run twice. They check `tableColumns()` or `sqlite_master` first.
- [ ] Each step runs once. Today the constructor writes the version only after every pending step has run, so a failure in step k reruns the earlier steps on the next start.
- [ ] A rerun of any step cannot stop the room from starting. Today `moveSitrepIntoDocuments` reads and drops `situation_report` without checking that the table exists. If a rerun reaches it after the drop, the constructor would throw on every start. This depends on whether Durable Object SQL wraps the constructor's writes in one transaction, which was not checked.

## 2. Agent status

**States.** `statuses[agent]` in synced state is `{ state: 'idle' | 'working', since }` (`shared/crew.ts`). An agent with no entry is idle.

**Derived, not stored.** `settledStatus` (`worker/crew/runs.ts`) sets `working` while a `main_run` row exists for the agent, or while any message has `thread_with = agent` and a `thread_run_at`. `since` is the earliest of those times.

**Transitions.** `settleStatus` recomputes the status after each of these:

- `agentContext`, which inserts the `main_run` row (`insert or ignore`);
- `threadContext`, which sets `thread_run_at`;
- `finishRun`, which deletes the `main_run` row;
- `failRun` and `failThreadRun`.

The Flue hooks in `.flue/agents/use-crew-member.ts` call these: `useAgentStart` → the context, `useAgentFinish` → finish. Flue's `submission_settled` calls `settleRun`, which fails the run only when the outcome is not `completed`.

**Ideal.**

- [ ] An agent stops being `working` when its run ends, even if no event arrives. Today there is no timeout. If `submission_settled` never arrives (the isolate is evicted, or the event queue in §16 drops it), the agent stays `working` until a later run of the same agent finishes. That later run also inherits the old `since`, because of `insert or ignore`.
- [ ] A completed run always clears its `main_run` row. Today, if `useAgentFinish` fails, `settleRun('completed')` returns early, so `main_run` stays. The same applies to `thread_run_at` for side-thread runs.

## 3. Run log and run steps

**Run** (`worker/crew/run-log.ts`). Outcome `working | done | failed`.

- none → `working`: `start()`, or `step()` when a step arrives first.
- `working` → `done` or `failed`: `settle()`, from `settleRun`.
- `open()` closes an earlier open run in the same conversation as `failed`, since one conversation runs one submission at a time.
- `settle()` on a run that already ended does nothing. `settle()` with no row inserts one and closes it.
- `RUNS_KEPT` = 10 runs per agent.

**Step** (`worker/crew/steps.ts`). `running | done | failed`. `applyStep`: `tool-start` → running, `tool-end` → done or failed, `thinking-start` → running, `thinking-end` → done (or the step is removed when its text is empty). At most `MAX_STEPS` = 40 per run.

**Ideal.**

- [x] A new submission closes an earlier open run in the same conversation. `open()`.
- [ ] Every run closes. Today a run whose close was lost stays `working` until the next submission in that conversation, and a closed side-thread has no next submission.
- [ ] Closing a run closes its steps. Today they stay `running`, and `stateOf` in `src/components/crew/run-steps.tsx` shows them as failed (tools) or done (thinking).

## 4. Message routing (CLEF)

**States.** A message's routing kind is `stack | room | route | everyone`, with `by` = `rule | model | you` (`shared/crew.ts`). `classify` and `askClef` are in `worker/crew/room.ts`.

**Transitions.**

- A message that ends in "..." → `stack`.
- An @mention → `route`, by rule.
- An everyone handle → `everyone`. The model picks the agents, and agents mentioned by name also wake.
- Otherwise the model picks `route` or `room`. A CLEF error → `room`.
- An admin pick before sending overrides CLEF. `correct` after sending sets `corrected` and wakes only the agents not woken already.
- `finishRun` calls `recordOutcomes`, which marks each `clef_decision` as `posted` or `silent` per agent.

**Ideal.**

- [ ] Stacked messages ride along with the next message that wakes someone, as `README.md` says. Today `stackedBodies` stops at the first message that is not `stack`, so stacked messages reach an agent only if the very next message wakes someone. If CLEF leaves that message in the room, they never reach anyone, and `correct` does not add them.
- [ ] Every `clef_decision` gets an outcome. Today a failed run skips `finishRun`, so its rows get none.

## 5. Wake budget and room turns

- `AGENT_WAKES_PER_HOUR` = 6, a sliding window in `agent_wake` (`takeAgentWake`).
- `ROOM_TURNS` = 8: `roomTurnLeft` checks whether the last 8 messages that are not receipts all came from the crew.
- Both apply in `postFromAgent` and `passNote`.

**Ideal.**

- [x] `passNote` reports a refused wake as an error.
- [ ] An agent learns when its @mention woke nobody. Today `postFromAgent` skips a refused wake with `continue`.

## 6. Side-threads

**States.** Open (`thread_closed_at` null) → closed. In parallel, the helper's thread run is idle or running (`thread_run_at`).

**Transitions.**

- `passNote` opens a thread and wakes the helper in conversation `thread:<id>`.
- `replyInThread`, checked by `planReply` (`worker/crew/threads.ts`). A reply closes the thread when it sets `close`, or when the thread reaches `THREAD_REPLIES` = 10.
- A helper's reply wakes the asker. An asker's reply wakes the helper while the thread stays open.
- `closeThread`.

**Guards.** The helper is not the asker and is active. The wake budget applies. Only the asker or the helper can reply. A closed thread refuses replies. Thread runs get no `pass_note` tool.

**Ideal.**

- [x] A thread closes after `THREAD_REPLIES` replies, and refuses replies once closed. `planReply`.
- [ ] A thread ends even when nobody replies or closes it. Today there is no timeout.
- [ ] The asker learns when the helper's run or wake fails. Today the failure is only logged in `.flue/crew.ts`.
- [ ] A closed thread's Flue conversation is removed. Today it stays.

## 7. Cards

**States.** Open → answered. A card is open when `answer` is null and it has actions, or when it is a flow with an unapproved step (`openCards`). The kinds are listed in `shared/crew.ts`.

**Transitions.** `answer()` sets `answer` to an action id or `dismiss`. Each kind has its own side effects: memory and a to-do for a change card, keep or drop for a charter card (§8), a report to the agent for a sketch or painting pick, `pickForStep` for a redo pick (§9).

**Guards.** 409 if the card was answered already. A `github` card can be answered only through `fileDraft`. The action id must exist. Cards with no actions (`know`, `brief`, `report`, `svgs`) can only be dismissed.

**Ideal.**

- [x] A card takes one answer. A second answer gets 409.
- [ ] A `github` card files at most one issue. Today `fileDraft` checks `message.answer`, then awaits the database and `github.file`, and only then writes the answer. A Durable Object serves other requests during an outbound fetch, so two "File it" clicks can both pass the check and file two issues. A reservation written before the first await would close this.

## 8. Charter entries

**States.** `proposed | kept | dropped` (`shared/crew.ts`). Rules in `worker/crew/charter.ts`.

**Transitions.**

- `proposeCharter` → `proposed`, with a card.
- Answering the card → `kept` ("keep") or `dropped` ("Not quite", or dismiss): `answeredEntry`.
- `addCharter` from the admin → `kept`.
- `editCharter` → `kept` or `dropped`, in either direction.

**Ideal.**

- [ ] One decision settles an entry, wherever the admin makes it. Today `editCharter` leaves the entry's card open, so after the admin keeps a proposed entry from the panel, a later "Not quite" or dismiss on the old card drops it.

## 9. Flow steps

**Storage.** Inside the card JSON: `card.sketches[i]` with `status?: 'approved'`, `redo?`, `expand?`, `versions[]` and `subflows[]` (`shared/crew.ts`). Logic in `worker/crew/flows.ts`; room code in `stepAction`, `postSketches` and `pickForStep`.

**Transitions.**

- Approve, unapprove, approve all (`setApproval`, `approveFlow`). These record an admin change and wake nobody.
- Redo or expand request (`requestStep`) wakes product-2. A new request replaces an earlier one of the same kind.
- product-2 answers a redo (`replyWithVersions`) → `redo.reply` is set.
- The admin picks a version (`pickVersion`) → `versions` grows, `redo` clears, the step is approved.
- product-2 answers an expand (`addSubflow`) → a subflow is added, `expand` clears.

**Guards.** `flowStepOf` and `sketchTargetError` refuse a sketch that is no longer a step's current picture.

**Ideal.**

- [x] An action on a sketch that is no longer a step's current picture is refused. `flowStepOf` and `sketchTargetError`.
- [ ] A redo or expand request never waits forever. Today a request whose wake fails, or that product-2 ignores, stays pending.
- [ ] A dismissed flow card takes no more step actions. Today `stepAction` does not check.

## 10. Paintings

`worker/crew/paintings.ts` and the tool in `.flue/tools/design.ts`, with durable steps `references` → `reserve` → `paint:<id>` → post.

**States.** Reserved (`error = UNPOSTED`) → posted with an image or SVG, or posted with an error (`postPaintings`). `PAINTINGS_PER_HOUR` counts reserved rows too.

**By design.** A row left `UNPOSTED` by a call that died still counts against the hour, and nothing retries it.

## 11. Weekly cycle and meeting

**Storage.** `WeeklySchema { briefAt, meetingAt, timezone }` in synced state. `meetingDue` = `briefAt` set and (`meetingAt` null or earlier than `briefAt`). Tables `meeting (brief_at, started_at)` and `meeting_report (brief_at, message_id)`.

**Transitions.**

1. No meeting due → brief written: `recordBrief` sets `briefAt`. The cron calls `briefDue` (`worker/crew/weekly.ts`), which fires in the Sunday 04:00 hour in the admin's time zone, more than 24 hours after the last brief.
2. Brief written → meeting started: the start button (`POST /crew/meeting`) or the `start_meeting` tool, through `recordMeetingStart`. A start needs a meeting to be due.
3. On the first start, command-2 is asked for a report. `fileReport` links it and wakes command-1.
4. Meeting started → closed: `closeMeeting` sets `meetingAt`, posts the minutes and directives, and wakes the agents.

**Ideal.**

- [x] A meeting starts only when one is due. `recordMeetingStart`.
- [ ] A meeting closes only after it started. Today `closeMeeting` does not check that a meeting is due or started.
- [ ] One brief per week. Today `write_brief` is not limited to the cron, so a second brief moves `briefAt`, the started meeting and its report (keyed by the old `brief_at`) are left behind, and a second report is requested.
- [ ] The meeting has one status. Today it is derived from three places.

## 12. Documents

`checkSave` (`worker/crew/documents.ts`) and `saveRevision`. Optimistic revisions: 0 (not written) → 1 → … → n.

**Guards.** A save to a missing document needs base revision 0 (404 otherwise). The base revision must equal the current one (409). Size limit `documentMax` (400). A name that belongs to another room's document is refused.

## 13. Workspace items

- **To-dos.** `done` 0 ↔ 1, with `done_at`. Done items show for 14 days.
- **Open items.** Open → closed through `closed_at`, guarded by `closed_at is null`. No reopen.
- **Admin changes.** `admin_change` rows are queued, then deleted as `takeAdminChanges` reads them. A failed or retried run loses them; a comment in the code says this is deliberate.
- **Read cursor.** The `cursor` table has `at` and `pending_at`. `unread` sets `pending_at`, and `finishRun` moves it to `at`. A failed run leaves `pending_at`, so the next run sees the same messages again.

## 14. GitHub log and deploys

**Items.** `open | closed | merged` in `github_item`, written by `githubWebhook` (`worker/crew/github-log.ts`) through `githubDelivery`. An older delivery never overwrites a newer state (`writeGithubItem`). `deleted` and `transferred` remove the item. Closed items older than 14 days are pruned. `takeDelivery` keeps delivery ids for 7 days to skip duplicates.

**Backfill.** A kv flag `github-checked-at`, false → true (`tendGithubLog`). It retries every hour until it succeeds.

**Deploys** per Worker and commit:

- Outcome `deployed | failed | cancelled` (`outcomeOf`). A rerun replaces the outcome and keeps the first `built_at`.
- `live_at` null → set (`markGithubDeployLive`), which also marks earlier builds of that Worker live. The webhook checks once, then again after `LIVE_RETRY_MS`; the hourly cron checks too (`checkLiveDeploys`).
- The ticks shown to the admin (`mergeTicksOf`): merged → built → live, or failed.

**Ideal.**

- [x] An older delivery never overwrites a newer state, and a duplicate delivery is skipped. `writeGithubItem`, `takeDelivery`.
- [ ] Every build is eventually seen live or failed. Today `workersAwaitingLive` looks only at builds from the last day, so a build not seen live within 24 hours keeps two grey ticks.
- [ ] Every Worker can be seen live. Today `liveCommit` knows only `sunlo` and `sunlo-admin`.
- [ ] Decide when a failed build stops showing as failed. Today it stays `failed` until a later build of that Worker goes live.

## 15. Feedback triage

Outcomes `filed | planned | duplicate | for_admin | not_planned | spam` (`shared/feedback.ts`).

**States.** Untriaged → offered (`offerFeedback`, from `POST /feedback/triage`) → triaged (`triageFeedback`). An id must have been offered before it can be triaged. A triage run gets only the triage tools (`useTriageRun`), and only the admin starts one.

**Ideal.**

- [x] An item is triaged only after it was offered. `triageFeedback`.
- [ ] One triage run at a time. Today there is no "triage running" state, so two clicks start two runs on the same items.
- [ ] Offers are cleared once triaged. Today they are never cleared.
- [ ] A failed triage run is in the run log. Today `observe` in `.flue/crew.ts` ignores triage conversations.

## 16. Agent runs and the hourly cron

**Run lifecycle** (`.flue/agents/use-crew-member.ts`, `.flue/crew.ts`): dispatch (`deliver` or `wake`) → Flue submission → `useAgentStart` adds the `<crew-context>` → model and tools → `useAgentFinish` → `submission_settled` (`observe`). Conversations are `memory`, `thread:<root>` and `triage:<time>`.

**Guards.** `CREW_DURABILITY` allows 3 attempts, with no timeout. Tools that write use durable steps (`step.do('post')`, then `step.do('wake')`), so a retry neither posts nor wakes twice. `DRAFTS_PER_RUN` and `EDITS_PER_RUN` limit GitHub writes, counted from the start of the run (`githubWritesThisRun`).

**Event queue.** `record()` in `.flue/crew.ts` is one promise chain per isolate. On an error it drops the room stub and logs.

**Hourly cron** (`.flue/cloudflare.ts`): product-1's daily run at 07 UTC → `briefDue` → `tendGithubLog` → `pruneImages`.

**Ideal.**

- [x] A retried tool neither posts nor wakes twice. Durable steps.
- [ ] A message whose dispatch failed is marked as not delivered. Today the failure is only logged, the message stays in the timeline, and the agent never runs.
- [ ] A failed event is retried. Today the event queue drops it, and a lost `settle` event causes the stuck states in §2 and §3.
- [ ] The GitHub limits hold for every run. Today, if `main_run` is missing, `githubWritesThisRun` counts from `now()`, which turns the limits off for that run.
- [ ] One failing cron step does not skip the others. Today an error in the first `deliver` is not caught, so it skips the brief, the GitHub upkeep and image pruning for that hour.
- [ ] Decide whether previews run the crons. Today they do not, so a preview room never prunes images or backfills GitHub.

## 17. Front end

- **Live socket** (`src/lib/crew.ts`). `useAgent` owns connect and reconnect. On each open after the first, the app invalidates every crew query. The app keeps no connection state of its own.
- **Optimistic send** (`src/lib/crew.ts`). A message goes from `pending:<uuid>` to the server's row, or is removed on error. Images upload once and are reused on a retry.
- **Dictation** (`src/lib/voice.ts`). `idle → recording → transcribing → idle`.
- **Speech playback** (`src/lib/voice.ts`). `playing: id | null` with a FIFO queue. `speakNow` cancels what is playing; `speakInTurn` queues. `voiceReplies` is persisted.

**Ideal.**

- [x] A failed send removes its pending message, and a retry reuses the uploaded images.
- [ ] One recorder at a time. Today `start()` awaits `getUserMedia` while the state is still `idle`, so a double toggle can start two recorders.
- [ ] The microphone is released on unmount. Today it is not.
