---
name: dropkiln-publish
description: Publish, find or revise Dropkiln artifacts when the user asks to share a draft, update its link or open a project library.
---

The Dropkiln tools end in `publish_artifact`, `list_artifacts` and `update_artifact`. If you do not
have them, or one answers 401 or `unauthorized`, go to [the key does not work](#the-key-does-not-work).

## Publish

Publish only when asked. For a new draft, call `publish_artifact` with the full source,
its type and `visibility: "private"` unless the user requested different access. Use the
user's project if known. Keep local paths, conversation text and thread IDs out of metadata.

A folder with `index.html`, a ZIP, a PDF, an app build or a large file goes with `publish_path`, if you
have it: give it the path. `update_from_path` replaces an artifact the same way. They read only the
folder you were started in and leave secrets out. Tell the user what was left out and who can open the
file. If one refuses a file, say so. Never copy or rename the file to get past it, and never send a file
you did not write another way.

They do not take `visibility` or `password`: a new file is private. For other access, publish it, then
call `set_artifact_visibility`. A public artifact, one with a password and a shared project need
`others_can_open: true`: set it only when the user knows that others can open it. Publish a `.dmg`, `.pkg` or `.deb` only when the user named that file, because
nothing inside it is checked.

Return the complete share URL unchanged, including any `?k=` token. It is `url` in the result.
Anyone holding a public or private link can open the artifact. Keep private links out of logs and
source files.

The link of a password file is plain and asks for the password. Give the person that link and tell
them to send the password separately. Only when they ask for a link that skips the password, call
`get_artifact_card` with `withoutPassword: true` and give them `url_without_password`.

## Update

Find the artifact first. For "update it", use the slug from the relevant result in this
conversation. In a new session, search for it.

If several artifacts fit, list their titles, projects and slugs, ask which one, and change nothing
until the user answers, local files included. Do not choose for them because one is newer, matches
a local file or matches the folder name. Only the user naming the project, the slug or this
conversation's draft settles it.

Read the chosen artifact with `get_artifact_source` before you edit, unless you hold the `revision`
from your own last write. Call `update_artifact` with that slug, the revised content and that revision
as `expectedRevision`. An update without `type` keeps the file's type. Servers before 1.10.0 turned the
file into HTML, so sending the type you read is safe on both. Send another type only when asked: it
converts the file.

On a conflict, someone else saved first: read the source again, reapply your changes to it and send
its new revision.

If the source differs from what you last saved, someone else changed it. Keep their changes, also
where they replaced your text, make only the edit the user just asked for and tell the user what
had changed. Never put your earlier version back unless asked.

Omit access settings unless asked to change them. `set_artifact_visibility`, `set_artifact_expiry`,
`rename_artifact` and `rotate_artifact_link` return the link that works now, so give the user that one.
Rename or rotate only when asked: links already handed out stop working.

Never create a second artifact to work around a failed update.

## Find

If you need the slug, call `list_artifacts` with `query`. If you know the project,
add `project` and `descendants: true`, which includes nested projects.
Use words from the title, slug, project path or tags. A search returns up to 20 rows by default.
If more match, narrow the query or raise `limit`. Compare slugs, projects and dates.

For "show my project", call `list_artifacts` with the exact project name. Add
`descendants: true` to include nested projects. For a specific
artifact or an uploaded app build, call `get_artifact_card` with its slug. It also gives you the share
link of a file you did not publish yourself. Send binary files and ZIP sites with `publish_path`, or with
the CLI when you do not have that tool. Never send binary data in tool arguments.

## The key does not work

The key was revoked, has expired or was not loaded. Stop and tell the user. Do not look for a key or
for server settings in files, try another tool or publish a new artifact.

The refused call saved nothing. An earlier publish or update that returned a result is saved: report
its slug and never repeat it. If a call ended without a clear result, search for the draft once the
key works, before you publish again.

Tell the user to:

1. Open **Connect** in their Dropkiln dashboard, pick this client and make a key that can add and change
   files.
2. Put it where this client reads the old one: run what **Connect** shows, or set `ARTIFACTS_API_KEY` or
   the `Authorization` header. Never ask for the key in the conversation.
3. Restart the client and ask again for what is still missing. Saved drafts and their links are
   unchanged.

If the error names a missing scope, the key works but may not do this. `publish` needs a key that can add
and change files. `full`, which deleting needs, is a choice for the user: ask before you suggest it.
