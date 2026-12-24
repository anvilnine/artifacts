---
name: dropkiln-publish
description: Publish, find or revise Dropkiln artifacts when the user asks to share a draft, update its link or open a project library in T3 Code.
---

Publish only when asked. For a new draft, call `publish_artifact` with the full source,
its type and `visibility: "private"` unless the user requested different access. Use the
user's project if known. Keep local paths, conversation text and thread IDs out of metadata.

For "update it", use the slug from the relevant result in this conversation.
If several artifacts fit, ask which one. Read it with `get_artifact_source` before you
edit, unless you hold the `type` and `revision` from your own last write. Call
`update_artifact` with that slug, the revised content, that type and that revision as
`expectedRevision`. Take the type and revision from the same read. On a conflict, someone
else saved first: read the source again, reapply your changes to it and use its new type
and revision. Change the type only when asked. Omit access settings unless asked to change them.
Never create a second artifact to work around a failed update.

For "show my project", call `list_artifacts` with the project name. For a specific
artifact or an uploaded app build, call `get_artifact_card` with its slug. Use the
CLI for binary uploads and ZIP sites. Never send binary data in tool arguments.

Return the complete share URL unchanged, including any `?k=` token. Anyone holding
that link can open the artifact. Keep it out of logs and source files.
