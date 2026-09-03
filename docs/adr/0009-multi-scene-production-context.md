# ADR-0009: Multi-scene projects and inherited production context

## Status

Accepted

## Context

The workbench originally stored one canvas per project and resolved runs and Agent sessions through `projectId`. Short drama and MV production need several independently runnable scenes that share stable characters, style, camera, sound, and quality rules without copying those rules into every prompt. Groups are useful for several nodes that share one shot-level setup, but forcing every production node into a group makes single-node work awkward and turns layout into a validation requirement.

The change must preserve existing projects, current prompt behavior when no production context exists, provider-neutral workers, and the existing optimistic canvas revision model. It must also prevent a run or Agent session from drifting to another scene after a user switches scenes.

## Decision

- A project owns multiple canvases. Each canvas is a scene and new projects receive one active scene named `默认场景`.
- Runs, batches, Agent sessions, and Agent operations bind an immutable `canvasId`; the legacy project canvas endpoint resolves the first active scene only for compatibility.
- Production context has four field-level scopes: project, scene, optional group, and node. Empty values inherit. Effective precedence is node, group, scene, then project.
- Project context stores stable visual, camera, audio, quality, negative, and character profiles. A scene owns an ordered collection of location bundles; each bundle keeps its location description, GEO, lighting, axis, ambience, and cast together. The scene identifies one default location. Groups and nodes share one sparse production-variable shape and may select a location by ID; an empty selection inherits.
- Groups remain ordinary optional layout and shared-variable scopes. Generation and validation never require a group.
- The contracts package owns the context resolver and prompt compiler. The API freezes raw graph, compiled graph, effective values, source mapping, and settings revisions into each run. Workers execute the frozen compiled graph and never read mutable settings.
- Neutral character, costume, and prop turnarounds use their node-authored prompt by default. Scene anchors and shot media inherit the applicable production context.
- Project settings use `settingsRevision`; scene graph and scene settings share the existing canvas `revision`. Agent writes use a unique `requestId` and advance the bound canvas revision so graph and settings events have one ordered stream.
- Agent startup snapshots project name/context, scene name/context, and graph. Undo checks both final revisions and restores all three atomically.
- Scene deletion is soft and the last active scene cannot be deleted. Runs and generated assets remain addressable.

## Consequences

### Positive

- Shared production rules have one source of truth and compiled prompts are reproducible.
- Scene switching cannot mix runs, cached node results, Agent edits, or event streams.
- A single node is a complete production unit; groups improve reuse without imposing structure.
- Existing graphs continue to run unchanged when all new contexts are empty.
- Legacy singular scene settings materialize as one stable `默认地点`; changing the default location also keeps the singular compatibility fields synchronized.
- Inspector provenance and worker execution use the same resolver.

### Negative

- Canvas saves and setting edits can conflict more often because they share one scene revision.
- Agent project-level edits hold the existing project lock, so two scenes cannot be Agent-edited concurrently in the first release.
- Every supported database provider needs a backfill migration. SQLite uses required-value triggers for newly added relation columns because it cannot promote an added column to `NOT NULL` without rebuilding live tables.
- Run snapshots grow because they include raw and compiled graph context.

### Neutral

- The first release keeps scene lifecycle actions user-only. Agent tools can modify the current project, scene, group, or node settings but cannot create, switch, duplicate, or delete scenes.
- Scene order is persisted, but manual reordering is not part of this release.

## Failure modes and mitigations

- **Concurrent human/Agent changes:** project lock disables human scene and setting edits; revision checks reject stale writes.
- **Duplicate tool delivery:** `(sessionId, requestId)` returns the prior result without applying again.
- **Worker observes later settings:** the worker reads only the frozen run snapshot.
- **Scene copy leaks output state:** copy remaps graph IDs and references but removes result snapshots and runtime state.
- **Location constraints bleed across spaces:** the settings UI edits one location bundle at a time, and the compiler resolves exactly one selected or default bundle for each node.
- **Undo overwrites later work:** undo requires both canvas and project settings revisions to equal the session finals.
- **Deleted scene loses history:** soft deletion preserves runs and assets; only active scene listing hides it.

## Non-functional requirements

- Scene list and settings reads remain ordinary indexed relational queries.
- No new service or deployment component is introduced.
- Database migrations support MySQL, PostgreSQL, and SQLite and backfill every existing execution and Agent record.
- Audit logs and Agent events record all Agent production-setting writes.
- Authorization remains scoped by the owning user and the registered Director thread.

## Alternatives Considered

**Treat groups as scenes**

- Rejected because group geometry and membership are editing concerns, while scenes need independent persistence, runs, history, deletion, and Agent binding.

**Copy project constants into every node prompt**

- Rejected because it creates drift, makes bulk correction expensive, and hides provenance.

**Compile prompts in the worker from live settings**

- Rejected because retries would not be reproducible and could execute settings that were never reviewed with the run.

**Create a separate context service or event-sourced store**

- Rejected as unnecessary operational complexity for the current single-application scale.

## References

- [ADR-0006: Interruptible canvas Agent orchestration](./0006-interruptible-canvas-agent-orchestration.md)
- [ADR-0007: Agent-owned story quality gates](./0007-agent-owned-story-quality-gates.md)
