# ADR-0011: Built-in MV production skill and two-layer shot structure

## Status

Accepted

## Context

The Director previously reused the story-video topology and MiniMax H3 prompt rules for MV work. That made a Provider generation node double as a final edit shot. In practice, Agents filled a song with 11–15 second continuous clips, treated static reference images as motion references, and left too little character interaction or editorial rhythm.

MV structure also varies materially: a project may be narrative, performance-led, choreography-led, conceptual, documentary, dual-world, one-take, mixed-media, or a deliberate combination. H3 syntax can express a clip, but it should not choose the structure of the finished MV.

## Decision

- Ship `mv-production-directing` as an always-enabled, read-only system Skill.
- Inject its complete prompt and bundled references into the Director only when the detected workflow is `music-video`.
- Record the loaded Skill name and version in the main Agent timeline so the automatic injection is visible without creating a canvas Skill node.
- Expose a Director-only `lyrics.lookup` tool for MV sessions. If the user did not explicitly request a lookup, require a `purpose=lyrics-lookup` approval before sending track metadata to LRCLIB; return synchronized LRC, normalized line cues, and converted SRT when available.
- Ask the Director to choose one primary MV form and at most one secondary form, recording the choice and ratio in the MV overview.
- Model time at two levels: short final edit shots and 5–15 second Provider generation clips. They are mapped explicitly and are not required to be one-to-one.
- Keep the 5-second minimum imposed by current video Providers. Reserve 12–15 second clips for real long action chains, choreography, or a declared one-take structure.
- For a non-one-take MV with at least six AutoDL clips, reject a plan when 70 percent or more of the clips are 11–15 seconds.
- Let the MV Skill decide musical function, interaction, edit rhythm, and shot structure before the H3 Skill formats the executable prompt.
- Treat static images as identity, scene, prop, composition, or true-first-frame references only. Motion and camera behavior come from explicit timing text or a Video motion reference.
- Do not rewrite existing canvases automatically. The rules apply when the Director creates or revises MV production plans.

## Consequences

The Skill is visible in the existing Skills interface without a user installation step, while remaining immutable like the built-in H3 Skill. Director context grows only for MV sessions. Existing H3 Skill nodes retain their stable version ID, and the worker distinguishes the H3 capability from other system Skills instead of treating every built-in Skill as an H3 compiler.

LRCLIB results remain third-party candidates: title, artist, version, and duration must be checked against the user's master audio. Line timestamps are lyric-onset anchors, not a beat grid, and a missing/declined lookup must fall back to a clearly marked “awaiting audio alignment” plan rather than invented timestamps.
