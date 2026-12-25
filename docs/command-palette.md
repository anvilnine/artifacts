# Command palette

Press **Cmd+K** (**Ctrl+K** on Windows or Linux) anywhere in the dashboard, or select **Search or run**. On a phone, tap the search icon.

Before you type, the palette lists recent files and projects, the commands you use most, and your saved searches. This browser keeps that history. The server does not.

## Keys

| Key | What it does |
| --- | --- |
| Up, Down | Move through the results |
| Enter | Open the file or project, or run the command |
| Tab | Show the actions for the result |
| Space | Preview the file, after an arrow key or while the search field is empty. Shift+Space works at any time |
| Shift+Enter | Select the file, to change several together |
| Shift+Up, Shift+Down | Select a run of files |
| Escape | Go back one step, then close |

Right-click a result to see its actions. Cmd-click or Ctrl-click selects it. On a touch screen, tap a file to see its actions. **Select with others** starts a selection there.

## Search

Words match titles, slugs, projects and tags. Add filters to narrow the list:

| Filter | Examples |
| --- | --- |
| `type:` | `pdf`, `html`, `md`, `react`, `site`, `redirect`, `bpmn`, `app`, `android`, `ios`, `apk` |
| `project:` | `project:studio`, `project:"Acme/Field notes"`. Projects inside it count too |
| `is:` | `public`, `private`, `password`, `disabled`, `expired`, `starred`, `unfiled` |
| `expires:` | `7d`, `today`, `tomorrow`, `never`, `2026-12-31` |
| `created:`, `updated:` | `today`, `yesterday`, `30d`, `2026-12-31` |
| `tag:` | `tag:launch` |

Two values of one filter widen the search: `type:pdf type:md` finds both. Different filters narrow it. A filter the palette cannot read finds nothing and says why.

You can write a sentence instead, such as `PDFs shared last week` or `private builds expiring tomorrow`. The palette shows the filters it understood above the results. It reads English words with fixed rules in your browser and calls no outside service. "Shared" and "published" mean the day the file was first published. Weeks start on Monday. A sentence with "not" or "without" is searched as words. Files whose names have the words you typed come first.

**Save this search** keeps a search in this browser under a name you choose.

## What you can paste or drop

- **A link from this server** finds its file or project. If the file is in Trash, you can restore it.
- **Any other web address** offers a short link. Choose its short name and who can open it.
- **Several lines of text, or HTML**, open the publish form. So does a file you drop on the palette. New files start private, and the palette copies the link after it publishes.

## Actions

- **One file:** copy the link, or copy it as Markdown, HTML, an embed, a QR code or a direct download link. Open, download, rename, move, tag or star it. Change who can open it, set an expiry, rotate its link or disable it. Compare and restore earlier versions, or move it to Trash.
- **Several files:** move, tag, download, copy links, change access, set an expiry, disable, or move to Trash.
- **A project:** open, rename, move, pin its tab, make a project inside it, or delete it while it is empty.
- **API keys:** find a key by name, see its scope and last use, then disable, enable or revoke it.
- **Trash:** find a deleted file, restore it or delete it permanently.
- **Agents and the CLI:** copy the setup for Claude Code, Codex, Cursor or your terminal.

A change that deletes something, lets more people in or cuts off a link asks first. The question names every item and starts on **Cancel**. Setting a password asks for the password instead.

Zipped sites have no download, because the server keeps their files and not the ZIP. They have no version history either.
