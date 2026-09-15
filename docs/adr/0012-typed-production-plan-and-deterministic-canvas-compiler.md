# ADR-0012: Typed production plans and deterministic canvas compilation

> 已于 2026-09-15 废弃，仅供历史查阅；当前实现以 ADR-0014 为准。

## Status

Accepted — 2026-09-04

## Context

ADR-0006 established one canvas-writing Director and read-only specialists. ADR-0007 added story approval and review gates, ADR-0009 added inherited production context, and ADR-0010 fixed H3 temporal/reference semantics. The previous Director still carried creative decisions, specialist checklists, provider syntax, reference numbering, node IDs, edge construction, batching, validation, and completion rules in one long prompt and service. A specialist completion event alone does not provide durable authorship, dependency, review-adoption, or staleness evidence.

Multi-shot production also needs whole-program invariants that should not be entrusted to model attention: exact duration coverage, continuity-key closure, provider capability compatibility, current-hash review evidence, idempotent compilation, and revision-safe writes.

## Decision

- Introduce immutable, versioned, canonical-JSON-hashed production artifacts: `StoryPlan`, `AssetBible`, `EditPlan`, `ShotPlan`, `PromptPackage`, and `ReviewReport`, assembled by reference into `ProductionPlan v1`.
- Keep one user-facing Showrunner/Director. Route only the roles required by the task: Story Editor, Continuity Designer, Cinematographer, Editor/Rhythm, Prompt Author, Independent Critic, and later generated-media QC.
- Specialists run as application-owned root worker threads with no dynamic tools. Each is bound to a server-issued `AgentRoleAssignment`, a scoped context hash, a versioned role profile, a server-owned strict output schema, and its real worker thread ID. A Director assertion that review occurred is not evidence. Native nested collaboration is not used for this path because the parent cannot reliably observe and ingest child tool output before the native spawn call returns.
- Model time at two levels. `editRange/editDurationMs` describe the final film; `generationDurationMs/generationTiming` describe a Provider-compatible source clip; `sourceRange` deterministically maps the selected source interval into the edit. Short final shots therefore do not need to violate a Provider's 5-second minimum or be padded in the finished cut.
- The Director resolves creative conflicts, asks users for material decisions, adopts artifacts, and records issue dispositions. It does not hand-author node IDs, edge batches, media numbering, mention HTML, or provider bindings.
- Implement the “canvas specialist” as a deterministic TypeScript `ProductionPlanCompiler`, not another agent. It accepts only fresh artifacts and produces a hashable `CanvasMutationPlan` without calling a model, filesystem, network, database, or generation provider.
- Only the root Director can call `canvas.commitProductionPlan`. Preview and commit bind plan hash, compile hash, base revision, lease, project lock, user, project, canvas, and idempotency key. The final graph is constructed and validated in memory, then stored atomically as one canvas revision with operation/commit audit records.
- Reference roles are explicit. Static images may provide style, subject, scene, or keyframe composition facts but do not imply a strict first or last frame unless a versioned provider capability explicitly supports it. Current ComfyUI bindings continue to normalize first/last references to keyframes.
- Preserve the existing session state, stop-before-interrupt lease invalidation, resume, undo, SSE sequence, focus mode, and “agents never run providers” boundaries.
- Roll out behind `AGENT_PRODUCTION_PLAN_V1=off|shadow|on`. Shadow mode records and compares the typed/compiled result without changing the canvas. Generated-media QC remains a separate disabled-by-default feature.

## Consequences

### Positive

- Specialist attention is bounded by role and data dependency instead of one ever-growing Director context.
- Authorship, review independence, adoption, approval, staleness, and replay become verifiable from durable state.
- Mechanical canvas work becomes deterministic, testable, idempotent, revision-safe, and cheaper in model tokens.
- Whole-film rhythm, duration, continuity, prompt completeness, and provider semantics can fail closed before a write.
- A single main conversation remains understandable while specialist traces stay inspectable.

### Negative

- The system gains schemas, artifact versions, migrations, routing, invalidation, gates, and compiler maintenance.
- Strict specialist JSON may require one repair retry and can fail when a model cannot follow the schema.
- Plans created under an older role profile or provider capability can become stale and require selective regeneration.
- Atomic full-plan commits need explicit graph-size limits and can do more in-memory work than the legacy 12-operation tool path.
- Provider-declared duration is not authoritative for the returned media file. Runtime editing and P1 media QC must probe the actual asset and apply `sourceRange`; a real 6-second request returned a 6.583-second file during validation.

### Neutral

- More agents do not guarantee artistic quality. This decision provides better specialization, evidence, and gates; real generated-media quality still requires human and P1 media-QC validation.
- The legacy low-level tools remain available during migration and for bounded direct edits; they are not the target production path.

## Alternatives Considered

### Give a Canvas Agent write access

Rejected. It would duplicate Director authority, weaken lease/revision safety, and move deterministic ID/reference work back into model attention.

### Keep one Director and only shorten its prompt

Rejected. Prompt trimming does not create durable artifacts, independent review evidence, whole-program validation, or deterministic compilation.

### Use a fixed pipeline for every request

Rejected. Direct node edits and single-shot work should not pay the latency and token cost of a full production team.

### Let every specialist write its own canvas section

Rejected. Parallel writes introduce ordering, conflict, rollback, and cross-agent consistency problems that the current unique-writer model intentionally prevents.

## Compatibility and Rollback

- `off` preserves the existing runtime and tools.
- `shadow` generates typed artifacts and semantic diffs but leaves legacy writes authoritative.
- `on` makes the production compiler authoritative for production workflows; bounded direct edits may temporarily use the legacy adapter.
- Existing sessions and operations are read without fabricated plans. A resumed legacy session starts its first plan revision from the current canvas baseline.
- Rollback changes the flag to `off`; append-only plan/artifact/review/commit records remain for audit and do not alter old canvas versions.

## References

- [Agent 制片编排架构 PRD](../PRD_AGENT_PRODUCTION_ORCHESTRATION_V1.md)
- [实施 TODO](../TODO_AGENT_PRODUCTION_ORCHESTRATION_V1.md)
- [ADR-0006](./0006-interruptible-canvas-agent-orchestration.md)
- [ADR-0007](./0007-agent-owned-story-quality-gates.md)
- [ADR-0009](./0009-multi-scene-production-context.md)
- [ADR-0010](./0010-h3-temporal-prompts-and-reference-binding.md)
