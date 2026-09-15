# ADR-0011: Built-in MV production skill and two-layer shot structure

> 已于 2026-09-15 废弃，仅供历史查阅；当前实现以 ADR-0014 为准。

## Status

Accepted

## Context

The Director previously reused the story-video topology and MiniMax H3 prompt rules for MV work. That made a Provider generation node double as a final edit shot. In practice, Agents filled a song with 11–15 second continuous clips, treated static reference images as motion references, and left too little character interaction or editorial rhythm.

MV structure also varies materially: a project may be narrative, performance-led, choreography-led, conceptual, documentary, dual-world, one-take, mixed-media, or a deliberate combination. H3 syntax can express a clip, but it should not choose the structure of the finished MV.

## Decision

- Ship `mv-production-directing` as an always-enabled, read-only system Skill.
- Inject its complete prompt and bundled references into the Director only when the detected workflow is `music-video`.
- Record the loaded Skill name and version in the main Agent timeline so the automatic injection is visible without creating a canvas Skill node.
- Expose a Director-only `lyrics.lookup` tool for MV sessions. Supplying a track title or other song metadata authorizes the lookup for that request and makes it mandatory before production planning; only sessions with no track metadata require a `purpose=lyrics-lookup` question. Search LRCLIB first, then the LrcAPI synchronized-LRC aggregator, and finally NetEase Cloud Music; return the selected version and duration together with downloaded LRC, normalized line cues, and converted SRT when available.
- Ask the Director to choose one primary MV form and at most one secondary form, recording the choice and ratio in the MV overview.
- Model time at two levels: short final edit shots and 5–15 second Provider generation clips. They are mapped explicitly and are not required to be one-to-one.
- Keep the 5-second minimum imposed by current video Providers. Reserve 12–15 second clips for real long action chains, choreography, or a declared one-take structure.
- For a non-one-take MV with at least six AutoDL clips, reject a plan when 70 percent or more of the clips are 11–15 seconds.
- Let the MV Skill decide musical function, interaction, edit rhythm, and shot structure before the H3 Skill formats the executable prompt.
- Treat static images as identity, scene, prop, composition, or true-first-frame references only. Motion and camera behavior come from explicit timing text or a Video motion reference.
- Do not rewrite existing canvases automatically. The rules apply when the Director creates or revises MV production plans.

## Execution and review updates (2026-09-06)

- A compact script node summarizes the accepted story and editing plan. Full artifact bodies are loaded only when a user or Agent explicitly opens them. Specialist threads expose progress, tools, output and failure details.
- Finish planning and materialize image/video nodes incrementally. Provider jobs run independently; one unfinished or rejected image does not hold unrelated writing work. Manual initial review is the default, and scoped candidate review can be saved while the Director owns creative edits.
- Bind the measured original recording through `mv_bind_audio`. Audio references use an explicit source range and FFmpeg slicing. Count performance/story proportions by edited duration; the MV view displays the resulting ratio. Missing word-level alignment remains visible rather than being invented.
- `keyframe` references may request `frameAnchor: first | last`. Adding `videoFrame: { position: last, timeMs?: number }` to a video source creates a visible video → extracted image → next video dependency. `timeMs` for `last` is the exclusive source cut end. The worker uses the selected actual candidate, caches extraction by file hash and frame index, and sends only the resulting image. AutoDL's current H3 workflow provides reference guidance, not a dedicated guarantee of exact first/last pixel frames.
- The compiler preserves paid results and existing dependencies during incremental/full commits, omits newly created unused anchors, and allocates shot positions using the complete edit order. Prompt media numbering comes from actual ordered inputs; final H3 sections and audio bindings are validated before submission.
- Charge execution reservations from each Run's frozen non-cache NodeRuns, rather than counting its full canvas snapshot. Keep queued work and uncertain failures reserved. Upstream candidate changes re-resolve static references and derived frames.
- Production context recovery uses persisted artifacts and user decisions with detail fetched on demand. SQLite interactive writes are serialized in process; transaction rollback releases the queue. These changes reduce application-side stalls but do not claim to fix every upstream model timeout.

## Consequences

The Skill is visible in the existing Skills interface without a user installation step, while remaining immutable like the built-in H3 Skill. Director context grows only for MV sessions. Existing H3 Skill nodes retain their stable version ID, and the worker distinguishes the H3 capability from other system Skills instead of treating every built-in Skill as an H3 compiler.

LRCLIB, LrcAPI, and NetEase Cloud Music results remain third-party candidates: title, artist, version, and duration must be checked against the user's master audio. Line timestamps are lyric-onset anchors, not a beat grid, and a missing/declined lookup must fall back to a clearly marked “awaiting audio alignment” plan rather than invented timestamps. A server-side gate rejects production planning and canvas writes when track metadata was supplied but the lyrics tool has not yet been attempted, so the Director cannot substitute an inferred song duration.
