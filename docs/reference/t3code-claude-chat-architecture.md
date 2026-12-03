# T3 Code: Claude chat architecture

Reference for a coding agent. Repo root: `T3Code/`. Line numbers were taken from `main` at commit `c27ae19937` (2026-12-02) and will drift; search for the named symbol when a line is off.

Abbreviations:
- CA = `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` (16.5k lines, mostly one `openSession` closure at 6584-16419)
- PA = `packages/provider-core/src/server/ProviderAdapter.ts`
- OV2 = `packages/contracts/src/orchestrationV2.ts`

## 1. Overview

T3 Code never puts Claude Code in a terminal. A Node server (Effect-TS) calls the Claude Agent SDK's `query()`, which spawns the Claude Code CLI as a piped child process. SDK messages are normalized into provider events, persisted as domain events in SQLite (event sourcing plus SQL projections), and streamed over a WebSocket RPC to web, desktop (Electron loading the web bundle) and mobile (React Native) clients. Clients reduce those events into a thread projection and render a virtualized timeline.

```
Composer (web)            ChatView / timeline (web)
   | dispatchCommand            ^ subscribeThread stream
   v                            |
ws.ts RPC  ->  ThreadMessageIntake -> OrchestratorV2 --(events + outbox, 1 SQLite tx)--> EventStore/PubSub
                                          |                                                |
                                     EffectWorker                                   ws.ts subscribe
                                          v                                                ^
                          ProviderTurnStartService / RunExecutionService  <--- ProviderEventIngestor
                                          v                                                ^
                               ProviderSessionManagerV2                                    |
                                          v                                                |
                              ClaudeAdapterV2 (ProviderAdapterV2) --- runtime.events ------+
                                          v
                        ClaudeAgentSdkQueryRunner -> SDK query() -> claude CLI (child process)
```

## 2. Inbound path: user message to SDK

1. WS RPC `orchestration.dispatchCommand`: `apps/server/src/ws.ts:2106`.
2. `ThreadMessageIntake.dispatchCommand` (`orchestration-v2/ThreadMessageIntake.ts:131`) claims attachments (`AttachmentClaims`) and calls `ThreadManagementService.dispatch` -> `OrchestratorV2.dispatch`.
3. `Orchestrator.ts`: `dispatchWithReceipt` (:17516) takes a per-thread `KeyedLock` (`ThreadCommandExecutor.ts`). `case "message.dispatch"` (:16873) -> `dispatchMessage`, producing domain events (`run.created`, ...) plus pending effects.
4. `EventSink.ts:93-140` `writeWithEffects` commits events and outbox rows in one SQLite transaction, then publishes to a PubSub (`persistence/OrchestrationEventStore.ts:306,787`). Idempotency: `CommandReceiptStore.ts` (re-sent `commandId` returns `replayed: true`).
5. `EffectOutbox.ts:36` effect kinds: `provider-turn.start|interrupt|steer|restart`, `runtime-request.respond`, `provider-session.apply-model-selection`, `provider-thread.rollback`, `checkpoint.capture`, others.
6. `EffectWorker.ts:276` (`provider-turn.start`) -> `ProviderTurnStartServiceV2.start` (`ProviderTurnStartService.ts:378`) -> `RunExecutionServiceV2.startRootRun` (`RunExecutionService.ts:700`) -> `session.startTurn` (:2358).
7. `ProviderSessionManagerV2` (`ProviderSessionManager.ts:258`): `open` -> `adapter.openSession` (:3529). Wraps `startTurn` (:2898), `steerTurn` (:2924), `interruptTurn` (:2930), `respondToRuntimeRequest` (:2951). Adapters come from `ProviderAdapterRegistryV2` (`ProviderAdapterRegistry.ts:63`).
8. Claude driver: `provider/Drivers/ClaudeDriver.ts:190` -> `createClaudeAdapterV2` (CA:16446) -> `makeClaudeAdapterV2` (CA:6352).
9. SDK boundary: service `ClaudeAgentSdkQueryRunner` (CA:986/1007), production layer `layerQueryRunner` (CA:1669), provided in `provider/ProviderOrchestrationAdapterInfrastructure.ts:63`. `query({ prompt, options: { ...options, spawnClaudeCodeProcess } })` at CA:1914. `prompt` is an async iterable over an Effect `Queue<SDKUserMessage>` (CA:1773); `offer` pushes into it (CA:2079).

## 3. Provider adapter interface (every provider implements this)

`ProviderAdapterV2` service (PA:899): `getCapabilities`, `planSelectionTransition`, `openSession` -> `ProviderAdapterV2SessionRuntime` (PA:772):

- `events: Stream<ProviderAdapterV2Event>`
- `ensureThread`, `resumeThread`, `startTurn`, `resumeTurn`, `compactThread`, `steerTurn`, `interruptTurn`, `respondToRuntimeRequest`
- `readThreadSnapshot`, `rollbackThread`, `forkThread`, `applyModelSelection`, `applyThreadTitle`
- `stopTask`, `stopSubagent`, `awaitBackgroundTasks`, `hasPendingBackgroundWork[ForThread]`, `backgroundTasksEndWithProcess`
- `mcpApps`, `mcpSignIn`

Inputs: `ProviderAdapterV2TurnInput` (PA:591), `SteerInput` (:635), `InterruptInput` (:647), `RuntimeRequestResponseInput` (:653), `RollbackTarget` (:673), `ForkThreadInput` (:693). Errors: `ProviderAdapterV2Error` union (PA:545).

`ClaudeAgentSdkQuerySession` (CA:830), the per-process handle: `messages` stream, `offer(SDKUserMessage)`, `setModel`, `applyFlagSettings`, `setPermissionMode`, `renameSession`, `stopTask`, `backgroundTasks`, MCP calls (`mcpServerStatus`, `readMcpResource`, `mcpAuthenticate`, `mcpSubmitOAuthCallbackUrl`, `reconnectMcpServer`, `callMcpTool`), `listPermissionRules`, `interrupt`, `close`.

## 4. Outbound path: SDK frames to clients

1. SDK async iterable -> Effect `Stream` (CA:2009). `openQuery` (CA:14305) runs `querySession.messages` under `sdkMessageLock` (CA:14679), forked into the session scope.
2. `handleSdkMessage` (CA:13478, prompt-echo gating) -> `handleRoutedSdkMessage` (:13413) -> `routeSdkMessage` (:13398) -> `handleSdkMessageFrame` (:11710).
3. `emitProviderEvent` (CA:7149) -> unbounded `Queue` exposed as `runtime.events` (CA:15711).
4. `RunExecutionService` subscribes (:1263), routes with `routeProviderEvent` (:412, :1739), persists through `ProviderEventIngestorV2.ingestNormalized` (:1829). Adapter-event to domain-event mapping: `ProviderEventIngestor.ts:472-692`.
5. Not persisted: `command_output.delta` and `prompt_suggestion.updated` go through `ProviderSessionManager.ts:3179/3202` to `CommandOutputHub` and the prompt-suggestion subscription.

## 5. SDK message mapping (inside `handleSdkMessageFrame`, CA:11710-13369)

| SDK frame | T3 handling |
|---|---|
| `system/init` | In the `openQuery` loop (CA:14691-14763): records init, permission mode, capabilities, `claude_code_version`, MCP statuses. A changed session_id (after `/clear` or a retry) is rewritten into `provider_thread.updated` (CA:7156). |
| `stream_event` (root, no `parent_tool_use_id`) | CA:12034-12133. `message_start`/`message_delta` -> context usage. `content_block_*` thinking -> `reasoningDeltas`; text -> `assistantDeltas`. `content_block_stop` completes the coalescer. |
| `assistant` snapshot | CA:12140-12219: reconcile streamed blocks by index, emit unstreamed text, complete thinking. Model, rate-limit and auth-failure detection at CA:12221-12256. |
| `tool_use` block | CA:12898. `Agent` -> pending subagent launch. `TodoWrite` -> `plan.updated` (todo_list). Others -> `ensureToolCallStarted`, classified by `classifyClaudeNativeTool` (CA:4302). |
| `tool_result` | CA:12944: `settleToolCall`, MCP app capture, task-list tools -> plan updates. |
| subagent frames | Buffered in `pendingSubagentFramesByToolUseId` (CA:12565) until the parent tool is known. Subagent text -> `subagent.updated` and child-thread `message.updated` (CA:13054-13102). |
| `system` subtypes | `task_started` (:12604), `task_progress` (:12771), `task_notification` (:12797), `status`/`compact_boundary` (:12315), `api_retry` (:12456), `model_refusal_fallback`/`informational` (:12407), `conversation_reset` (:12305). |
| `rate_limit_event` | :11757 |
| `prompt_suggestion` | -> `prompt_suggestion.updated` (:11721) |
| `result` | CA:13200-13368: classify usage-limit/auth/failure, then `finalizeActiveTurn` (CA:10405) -> `provider_turn.updated` (token usage) and `turn.terminal` (CA:10631-10662). A result that arrives while a steer is pending is held (`heldResult`). |

Query options: `makeClaudeQueryOptions` (CA:2610). `includePartialMessages: true`; `systemPrompt` preset `claude_code` plus appended runtime and T3 MCP instructions; `thinking: {type:"adaptive", display:"summarized"}`; `canUseTool`, `onElicitation`, `onUserDialog` (only `resume_return`, CA:14059), a `Stop` hook (CA:14313); `additionalDirectories` (cwd, extra roots, attachments dir). New sessions pass `sessionId`, existing ones pass `resume` (CA:2676).

## 6. Text streaming and coalescing

- `Adapters/ProviderTextDeltaCoalescer.ts:44`: buffers per `(turnId, itemId)`, flushes dirty buffers every `flushIntervalMs`. `complete` emits final text; `flushTurn` drains on cut-off.
- Claude uses two coalescers at 50 ms: `reasoningDeltas` (CA:10137) -> `turn_item.updated` type `reasoning`; `assistantDeltas` (CA:10231) -> `publishAssistantArtifacts` -> `node.updated`, `message.updated`, `turn_item.updated` (CA:10185).
- A second 50 ms layer on the wire: `orchestration-v2/ThreadLiveEventCoalescer.ts` (streaming assistant `message.updated`).

## 7. Approvals and AskUserQuestion

Server, `canUseToolEffect` (CA:13628), bridged to the SDK with `runPromise` (CA:13894). Decision order:
1. No active turn: deny.
2. `AskUserQuestion`: create a `user_input` runtime request (`claudeUserInputQuestions` CA:6061), await a `Deferred` in `pendingRuntimeRequests`, return `allow` with `updatedInput.answers` (`claudeSdkUserInputAnswers` CA:6111).
3. `ExitPlanMode`: capture as `proposed_plan`, always deny with a "wait for user" message.
4. Plan mode with approvals `never`: deny.
5. `!requiresClaudeApproval` (CA:4218): allow.
6. Bypass mode: deny Bash `rm` safety-check reasons.
7. Otherwise: approval runtime request (`buildApprovalRequestArtifacts` CA:9976), await, convert with `permissionResultFromDecision` (CA:5078).

Each request emits `node.updated`, `runtime_request.updated`, `turn_item.updated`. Response path: client `runtime-request.respond` -> `Orchestrator.ts:16907` -> outbox -> `EffectWorker.ts:535` -> `RuntimeRequestService.ts:118` -> adapter `respondToRuntimeRequest` (CA:16209) fulfils the `Deferred`. On SDK abort: `cancelWithdrawnRequest` (CA:10094). MCP elicitations: `onElicitationEffect` (CA:13897). Approvals are live-only: `approvalCallbacksAreLiveOnly: true`, `pendingRequestsSurviveRestart: false` (CA:675).

Client:
- Source: `projection.runtimeRequests` (pending) plus `approval_request`/`user_input_request` turn items. `pendingRequestsAtom` (`packages/client-runtime/src/state/threadDetail.ts:573`) -> `derivePendingThreadRequests` (`state/threadRequests.ts:494`).
- Tool approvals render inline on the matching work row (`TimelineWorkEntryRow.tsx:411`, `TimelineWorkGroupRows.tsx:627` -> `TimelinePendingApprovalRow.tsx`); unmatched ones in the list footer (`MessagesTimeline.tsx:1383-1394`). Buttons: `ComposerPendingApprovalActions.tsx`. Child-thread approvals: `ChildThreadApprovals.tsx`.
- AskUserQuestion: `ComposerPendingUserInputPanel.tsx` in the composer's top drawer (`ChatComposer.tsx:3916`). Drafts: `usePendingUserInputDraft`, `client-runtime/state/pendingUserInput.ts`. History row: `QuestionAnswerHistory` (`TimelineWorkEntryRow.tsx:832`).
- Responses: `chat/usePendingThreadRequests.ts:297-510` -> `respondToApproval` / `respondToUserInput` / `dismissUserInput` (`client-runtime/state/threadCommands.ts:446-462`) -> `runtime-request.respond` or `thread.user-input.dismiss` (`operations/commands.ts:1057-1094`; schemas OV2:3862-3877).

## 8. Turn control

- Interrupt: `interruptTurn` (CA:15296). Marks `interruptedTurns`, calls `query.interrupt` (10 s timeout) then `query.close`, waits up to `CLAUDE_STOP_CONFIRM_TIMEOUT_MS` (10 s); on timeout returns `ProviderAdapterInterruptTimeoutError` and the UI offers Force stop. Client: `useThreadLifecycle.tsx:212,452` -> `run.interrupt` (`commands.ts:1049`).
- Steer: `steerTurn` (CA:15447) sends an `SDKUserMessage` with `priority:"next"` (`"now"` would cancel tools in flight). Moves foreground subagents to background first (5 s deadline). Tracks `pendingSteers`; `markSteersAccepted` emits `steer.updated`.
- Dispatch modes on `message.dispatch` (OV2:3725/3762): `start_immediately`, `steer_active`, `queue_after_active`, `restart_active`, `defer_start`.
- Model switch: `provider-session.apply-model-selection` (`EffectWorker.ts:245`) -> `applyModelSelection` (CA:15970). During a running turn it becomes `pendingSelection`; otherwise `applySelectionLive` (CA:14274): `setModel` + `applyFlagSettings` (effort, fastMode, ultracode). `canApplyClaudeSelectionLive` (CA:2443) forces a new process when thinking changes, effort is cleared or the alias is pinned.
- Permission mode: `claudeRuntimeQueryPolicyForRuntimePolicy` (CA:3960) feeds `queryPolicyKey`; a different key closes and replaces the CLI process (`supportsRuntimeModeSwitchInSession: false`). Blocked while background work runs (`ClaudeBackgroundWorkBlocksQueryReplacementError`, CA:14466).

## 9. Sessions, resume, fork, rollback

- `ensureThread` (CA:15769) allocates the Claude session UUID but starts no process. The CLI spawns lazily on the first `startTurn` via `openQuery`. A live process is reused when `nativeThreadId`, `queryPolicyKey` and identity match; a stale one (transcript changed outside T3) is replaced unless background work is running (CA:14360-14388).
- Resume: `shouldResume = resumeSessionAt || openedWithResume || hasPersistedProviderTurn` (CA:14517). History read via SDK `getSessionMessages` in a worker; `resumeSessionAt` moved before trailing aborts (`claudeResumeSessionAt` CA:1538); `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` set (CA:1785-1819). `resumeThread` (CA:15802) refuses empty or missing imported sessions.
- Fork: `forkThread` (CA:16344) -> `queryRunner.forkSession` (CA:2315), using SDK `forkSession` directly or `apps/server/src/claudeHistoryWorker.ts` when a custom `CLAUDE_CONFIG_DIR` is set. Records `forkHeadMessageId` because the SDK remaps uuids.
- Rollback: `rollbackThread` (CA:16264) sets `nativeConversationHeadRef` to a `resumeSessionAt` uuid, or allocates a new session for a `thread_start` target.
- Prompt uuids are fresh every turn (CA:14830): native sessions can outlive the database and Claude skips previously recorded prompts.
- `readThreadSnapshot` is not implemented for Claude (CA:16256, `canReadThreadSnapshot: false`).

## 10. Process lifecycle

- `spawnClaudeProcessGroup` (CA:444): `/bin/sh` watcher script (CA:429). fd 4 holds the launch until the PID is registered; EOF on fd 3 kills the group; SIGKILL to the group on exit. Stderr is always drained.
- Without an agent scope, `makeClaudeDescendantPoll` (CA:612, `ps` every 1 s) reaps escaped descendants.
- Windows: `SpawnWorker.spawnPiped` (CA:1880).
- Stderr tail classifies startup failures only: `ClaudeCodeRootRefusalError`, `ClaudeConversationNotFoundError`, `ClaudeCodeStartupExitError` (CA:2013-2045).
- MCP: `claudeMcpQueryOverrides` (CA:2943) registers T3's HTTP MCP server as `t3-code` with an Authorization header; user servers pass through. Servers are sent after boot with `setMcpServers` so credentials stay out of argv (CA:1924-1968), with separate boot and registration timeouts.
- Background shell output: `ClaudeTaskOutputTail.ts:61` polls `<tmp>/claude-<uid>/<project>/<session>/tasks/<taskId>.output` every 250 ms -> `command_output.delta`. Relies on a private Claude layout; falls back to the final result.
- Workflows: `claudeWorkflowProgress.ts` (`mergeClaudeWorkflowProgress` :124, `parseClaudeWorkflowRunHandles` :91).

## 11. Attachments

`makeClaudeUserMessageWithAttachments` (CA:3622): images as base64 `image` blocks (gif, jpeg, png, webp; mime sniffed from bytes); PDFs as `document` blocks under a per-session budget (`reserveClaudePdfBudget`, persisted in `nativeMetadata.claudeAttachmentBudget`); other files by path. `/skill` dispatch: `planClaudeSkillDispatch`. Client: `ComposerAttachButton`, `ComposerAttachmentStrip`, `useComposerAttachmentIntake.ts`, `lib/attachmentUploadQueue.ts`.

## 12. Domain model and persistence

Event-sourced with SQL projections and a transactional effect outbox.

- Commands: `OrchestrationV2Command` (OV2:3418), server-only `OrchestrationV2InternalCommand` (~OV2:4255). Main ones: `message.dispatch`, `run.interrupt` (:3813), `queued-message.promote-to-steer` (:3821), `runtime-request.respond` (:3863), `thread.fork` (:3887), `thread.model-selection.set` (:3712), `thread.runtime-mode.set` (:3700), `thread.interaction-mode.set` (:3706), `thread.stop`, `thread.create`.
- Events: `OrchestrationV2DomainEvent` (OV2:2284): `thread.*`, `run.*`, `run-attempt.*`, `node.updated`, `subagent.updated`, `provider-session.*`, `provider-thread.updated`, `provider-turn.updated`, `runtime-request.updated`, `message.updated`, `turn-item.updated`, `plan.updated`, `checkpoint.*`, `context-handoff.updated`, `context-transfer.*`. Stored as `{sequence, commandId, event}` (OV2:2735).
- Entities: `AppThread` (:547), `Run` (:878), `ExecutionNode` (:968), `Subagent` (:1094), `ProviderSession` (:1167), `ProviderThread` (:1321; `nativeThreadRef` holds the Claude session id, `nativeConversationHeadRef` the resume point), `ProviderTurn` (:1415), `RuntimeRequest` (:1479; `responseCapability` `live|message|not_resumable`), `ConversationMessage` (:1589), `PlanArtifact` (:1661), `Checkpoint` (:1693).
- `TurnItem` union (:1996): `user_message`, `assistant_message`, `reasoning`, `command_execution`, `file_change`, `web_search`, `dynamic_tool`, `approval_request`, `user_input_request`, `subagent`, `todo_list`, `proposed_plan`, `compaction`, `system_notice`, `error`, more.
- Projection aggregate: `OrchestrationV2ThreadProjection` (:2443). Sidebar row: `ThreadShell` (:2506).
- Ids: `nativeTurnId = "turn:${attemptId}"` (CA:4829). Native item ids: `${message.id}:text:${n}`, `${message.id}:thinking:${n}`, tool_use id, `assistant:${runId}`, `terminal-failure:${providerTurnId}`; turned into turn-item ids by `idAllocator.derive.turnItemFromProviderItem`.
- SQLite (`node:sqlite`, `persistence/Sqlite.ts`). Migration `persistence/Migrations/055_OrchestrationV2.ts` creates `orchestration_v2_events`, `orchestration_v2_command_receipts` and `orchestration_v2_projection_{threads,runs,run_attempts,nodes,provider_sessions,provider_threads,provider_turns,runtime_requests,messages,plans,turn_items,checkpoint_scopes,checkpoints,context_handoffs,context_transfers}`. Follow-ups in `Migrations/OrchestrationV2/*`. Projection writer: `ProjectionStore.ts`. Provider event writes are batched by `ProviderCommitBatch.ts` (64 events, 1 MB or 100 ms; `T3CODE_PROVIDER_COMMIT_BATCHING`).

## 13. Transport (WebSocket RPC)

- Methods: `ORCHESTRATION_V2_WS_METHODS` (OV2:4259): `dispatchCommand`, `subscribeThread`, `subscribeShell`, `subscribeCommandOutput`, `subscribePromptSuggestion`, `launchThread`, `getTurnItem`, others. Schemas: `OrchestrationV2RpcSchemas` (OV2:4930); RPC group in `packages/contracts/src/rpc.ts:2220+`. Handlers: `apps/server/src/ws.ts:2106-2452`.
- `subscribeThread` input (OV2:4494): `afterSequence`, `acceptBoundedSnapshot`, `acceptDedupedBodies`, `acceptCompactIds`, more. Implementation `subscribeOrchestrationV2Thread` (`ws.ts:953`).
- Stream items (OV2:4609): `snapshot | synchronized | event | unknown-event`.
  - No cursor: `snapshot` (full or bounded window), optional `synchronized`, then live events from `streamStoredEventsFrom(snapshotSequence)` through `coalesceThreadLiveStream`.
  - With `afterSequence`: replay at most 128 events and 1 MB (`ThreadStream.ts:18-25`, `decideThreadResume` :100); larger gaps fall back to a snapshot (`ws.ts:1103-1145`).
  - The server subscribes before reading, so overlaps happen; clients dedupe by `sequence`. Unknown event types still advance the cursor.
- Wire shaping: `WireProjection.ts` (`projectDomainEventForWire`, `makeLiveBodyDeduper`).

## 14. Client runtime (shared by web and mobile)

Packages: `packages/contracts` (schemas), `packages/client-runtime` (connection, RPC, state, commands), `packages/shared` (projection and model helpers). State uses Effect `effect/reactivity` atoms (`@effect/atom-react`); zustand only for UI/local state.

- Connection: `client-runtime/src/rpc/session.ts` (`RpcSessionFactory.make` :194; 15 s open timeout; pings). `connection/supervisor.ts` `EnvironmentSupervisor` (:277): jittered exponential backoff, reset on retry and app-foreground wakeups (`connection/wakeups.ts`).
- `rpc/client.ts` `subscribeDynamicMapped` (:301): re-runs subscriptions on a new session, resubscribes on transport failure with backoff capped at 30 s, never retries auth failures.
- Thread sync: `state/threads.ts` `makeEnvironmentThreadState` (:255).
  - Cold open: seed from persisted cache (`EnvironmentCacheStore.loadThread`) and use its `snapshotSequence` as `afterSequence`; otherwise HTTP `ThreadSnapshotLoader` or a socket bounded snapshot.
  - `snapshot` replaces the projection; `event` items are deduped by sequence and applied in one batch (`applyEventsLocked` :559); a no-op batch keeps the same object (:672). Items are held until `synchronized` so a replay renders once (`receiveItems` :743).
  - Status: `empty | cached | synchronizing | live | deleted` (`state/threadState.ts:6`).
  - Defect -> `forceSnapshot` and resubscribe. Cache persistence waits until a run settles (`shouldPersistThread` :505).
  - Older history: `loadEarlier` (:790), merge in `threadHistoryMerge.ts`. Stale running items repaired via `getTurnItem` (`reconcilePendingWork` :985).
- Reducer: `applyOrchestrationV2ProjectionEvent` (`state/orchestrationV2Projection.ts:304`).
- Derived atoms: `createEnvironmentThreadDetailAtoms` (`state/threadDetail.ts:290`): `quietThreadAtom` (:322, ignores streamed text via `sameThreadStructure` :251), `visibleTurnItemsAtom` (:360), `timelineVisibleTurnItemsAtom` (:394), `assistantMessageTextAtom` (:406, per-message live text), `pendingRequestsAtom` (:573), plus status, history, error, queued count, subagents.
- Commands: everything goes through `orchestration.dispatchCommand` (`operations/commands.ts:335`), resent after socket loss (:354). Send: `startThreadTurn` (:827).

## 15. Web UI (`apps/web/src`)

- Routes: `routes/_chat.tsx` renders `ThreadRouteView` for server and draft threads so draft promotion keeps the same ChatView mounted.
- `components/ChatView.tsx` (default export :484): reads quiet atoms (`useQuietThreadProjection` :556, `useThreadStatus` :586, `useQuietThreadVisibleTurnItems` :605, `usePendingThreadRequests` :1518). Renders `ChatHeader`, `ThreadTimeline` (:3706), `ChildThreadApprovals`, composer surface, `ProviderSubagentBar`, `ChatComposer` (:3913), `ComposerBannerStack`, `QueuedRunsControl`, `ChatRightPanel` (diff, preview, details), terminal drawers.
- Events to rows: `session-logic.ts` `deriveTimelineEntriesFromVisibleTurnItems` (:587) -> `MessagesTimeline.logic.ts` row kinds (:552-702): `work`, `work-live`, `working`, `thinking`, `work-toggle`, `viewed-images`, `turn-fold`, `attempt-fold`, `context-compaction`, `message`, `assistant-meta`, `event`, `proposed-plan`, `html-render`, `sent-message`, `mcp-app`, `worktree-setup`. Stable identity: `useTimelineRows.ts`, `hooks/useIncrementalTimelineEntries.ts`.
- Timeline: `chat/MessagesTimeline.tsx`, virtualized with `@legendapp/list` `LegendList` (:1445), memoized `TimelineRowContent` (:1661), shared context via `timelineRowContext.ts`, scroll anchoring in `timelineScrollAnchoring.ts`.
- Rows: user `TimelineUserMessageRow.tsx`; assistant `TimelineAssistantRows.tsx` (`AssistantTimelineRow` :28, subscribes to its own text at :32) -> `ChatMarkdown`; tools `TimelineWorkGroupRows.tsx`, `TimelineWorkEntryRow.tsx` (`WorkEntryLogRow` :349), inspector `V2ItemInspector.tsx`; diffs via `diffPanelStore.ts` -> `DiffPanel.tsx`; plans `ProposedPlanCard.tsx`; subagents `TimelineV2EventRow.tsx` (`V2SubagentGroup` :85).
- Markdown streaming: `ChatMarkdown.tsx` splits text into blocks (`chat/markdownStreamBlocks.ts`) and caches every block except the last while streaming (:2257).
- Composer: `chat/ChatComposer.tsx`. Tiptap editor (`ComposerPromptEditorTiptap.tsx`), slash menu (`ComposerCommandMenu`, `useComposerMenuItems.ts`), attachments, `ComposerFooterControls.tsx` -> `ProviderModelPicker.tsx`, `ComposerModelEffort.tsx`, `TraitsPicker.tsx`, runtime-mode menu (`runtimeModeConfig.ts`), Send/Stop in `ComposerPrimaryActions.tsx`. Send hook `useComposerSend.ts`; optimistic rows `optimisticUserMessages.ts`; drafts in zustand `composerDraftStore.ts`.
- React Compiler is on (`apps/web/vite.config.ts:325`).

Claude-specific UI is small: driver kind `claudeAgent`; defaults in `packages/contracts/src/model.ts:122`; model list and effort options come from the server (`ServerProvider.models`); ultrathink (`isClaudeUltrathinkPrompt` `shared/model.ts:379`, `applyClaudePromptEffortPrefix` `ChatView.logic.ts:1235`); insight fences (`markdownStreamBlocks.ts:9`); stopping native subagents only for `claudeAgent` (`ThreadRelationshipsControl.tsx:927`); settings in `components/settings/ProviderSettingsForm.tsx:143-160`.

Mobile (`apps/mobile`) uses the same client-runtime atoms (`src/state/threads.ts:44`) with its own UI (`features/threads/ThreadFeed.tsx`, `ThreadComposer.tsx`, `PendingApprovalCard.tsx`, `PendingUserInputCard.tsx`). Desktop (`apps/desktop`, Electron) loads the web bundle over `t3code://app/` and exposes `window.desktopBridge` (`src/preload.ts:106`).

## 16. Tests

- Adapter: `Adapters/ClaudeAdapterV2.test.ts` (~790 tests) with fake `ClaudeAgentSdkQueryRunner` services and a fake CLI (`makeFakeClaudeCli` :3556); runner tests in `ClaudeAgentSdkQueryRunner.test.ts`.
- Replay: `ProviderReplayEntry` (OV2:5017) NDJSON entries `expect_outbound | emit_inbound(afterMs) | runtime_exit`. Claude protocol id `claude-agent-sdk.query` (`ClaudeAdapterV2.testkit.ts:50`); `makeReplayQueryRunner` (testkit:491); harnesses at testkit:2830/2849. Fixtures in `orchestration-v2/testkit/fixtures/claude_*/`, recorded by `apps/server/scripts/record-claude-agent-sdk-replay-fixture.ts`, run by `testkit/ClaudeReplayFixtures.integration.test.ts`.
- Client runtime: `state/threads-sync.test.ts`, `state/orchestrationV2Projection.test.ts`, `state/threadDetail.test.ts`, `state/threadCommands*.test.ts`, `rpc/client.test.ts`, `connection/supervisor.test.ts`.
- Web: Vitest browser tests with a fake environment (`apps/web/test/fakeEnvironment.ts`, fake `subscribeThread` :520): `ChatView.browser.test.tsx`, `MessagesTimeline.browser.test.tsx`, `ChatMarkdown.browser.test.tsx`, `ComposerPendingUserInputPanel*.browser.test.tsx`, `Sidebar.browser.test.tsx`.
- Command: `vp test run`.

## 17. Gotchas from code comments

- Prompt-echo gating (CA:13478-13626): Claude can emit frames for a different turn (a background wake) before echoing this turn's prompt uuid. Frames wait in `heldRootFrames`; `promptEchoMode` is `unknown | acknowledged | early | result_only`.
- `query()` boot has no bound in the SDK and can take about a minute on an overloaded host, so it gets its own timeout before `setMcpServers` (CA:1937).
- `canUseTool` is installed in every mode on purpose; the SDK's "shadowed" warning is suppressed (CA:1649-1667).
- A model change waits for the running turn so one run keeps one model (CA:15994).
- Stop can time out with the turn still open, which is why Force stop exists (CA:15355).
- Subagent uuids exist only in the sidechain transcript, so resume and fork can't target them (CA:12231).
- The `<synthetic>` model marks CLI notices or API errors and is excluded from usage and model tracking (CA:12223, :12511).
- Claude 5.1+ writes pre-tool text as thinking or summaries; `claudeWritesUpdatesAsThinking` re-emits it (CA:12180), and the `send_to_user` instructions exist for the same reason (CA:2593).

## 18. Minimum pieces to copy into another app

1. One SDK client per chat, fed by a queue of user messages, with `includePartialMessages`, `canUseTool` and `resume`.
2. A normalizer from SDK frames to your own item types (user, assistant text, reasoning, tool call with status, request, notice), keyed by stable native ids so updates are upserts.
3. Text delta coalescing at about 50 ms before anything goes on the wire.
4. A request table (pending approval or question) whose response resolves a promise inside `canUseTool`.
5. Interrupt as `interrupt()` with a timeout, then `close()`.
6. Events with a monotonic sequence number, a snapshot on first subscribe, and replay from `afterSequence` on reconnect.
7. Client: keep streamed text out of the structural state so only the streaming row re-renders; virtualize the timeline; cache finished markdown blocks.
