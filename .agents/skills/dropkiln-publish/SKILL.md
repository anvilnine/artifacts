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

If you need the slug, call `list_artifacts` with `query`. If you know the project,
add `project` and `descendants: true`, which includes nested projects.
Use words from the title, slug, project path or tags. A search returns up to 20 rows by default.
If more match, narrow the query or raise `limit`. Compare slugs, projects and dates.
If several fit, ask which draft to use before editing or sharing.

For "show my project", call `list_artifacts` with the exact project name. Add
`descendants: true` to include nested projects. For a specific
artifact or an uploaded app build, call `get_artifact_card` with its slug. Use the
CLI for binary uploads and ZIP sites. Never send binary data in tool arguments.

Return the complete share URL unchanged, including any `?k=` token. Anyone holding
that link can open the artifact. Keep it out of logs and source files.
