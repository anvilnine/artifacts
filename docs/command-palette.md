# Command palette

Press **Cmd+K** (**Ctrl+K** on Windows or Linux) anywhere in the dashboard, or select **Search or run**. On a phone, tap the search icon.

Before you type, the palette lists recent files and projects, the commands you use most, your saved searches and a few actions. An empty library shows only where to start. This browser keeps the history. The server does not.

## Keys

| Key | What it does |
| --- | --- |
| Up, Down | Move through the results |
| Enter | Open the file or project, or run the command |
| Tab | Show the actions for the result |
| Space | Preview the file, after an arrow key or while the search field is empty. Shift+Space works at any time |
| Shift+Enter | Select the file, to change several together |
| Shift+Up, Shift+Down | Select a run of files |
| Cmd+Z or Ctrl+Z | Undo the last change, while the search field is empty |
| Escape | Go back one step, then close |

In a question, Tab and the arrow keys move between its two buttons. It starts on **Cancel**.

Right-click a result to see its actions. Cmd-click or Ctrl-click selects it. On a touch screen, tap a file to see its actions. **Select with others** starts a selection there.

## Search

Words match titles, addresses, projects and tags. A file whose whole name you typed comes first. Add filters to narrow the list:

| Filter | Examples |
| --- | --- |
| `type:` | `pdf`, `html`, `md`, `react`, `site`, `shortlink`, `bpmn`, `app`, `android`, `ios`, `apk` |
| `project:` | `project:studio`, `project:"Acme/Field notes"`, `project:none`. Projects inside it count too |
| `is:` | `public`, `private`, `password`, `off`, `ended`, `starred`, `no-project` |
| `ends:` | `7d`, `today`, `tomorrow`, `never`, `2026-12-31` |
| `created:`, `updated:` | `today`, `yesterday`, `30d`, `2026-12-31` |
| `tag:` | `tag:launch` |

Two values of one filter widen the search: `type:pdf type:md` finds both. Different filters narrow it. A filter the palette cannot read finds nothing and says why.

You can write a sentence instead, such as `PDFs shared last week` or `private builds ending tomorrow`. The palette shows the filters it understood above the results. It reads English words with fixed rules in your browser and calls no outside service. "Shared" and "published" mean the day the file was first published. Weeks start on Monday. A sentence with "not" or "without" is searched as words.

**Save this search** keeps a search in this browser under a name you choose.

## What you can paste or drop

- **A link from this server** finds its file or project. If the file is in Trash, you can restore it.
- **Any other web address** offers a short link. Choose its short address and who can open it.
- **Several lines of text, or HTML**, open a short publish form. So does a file you drop on the palette. New files start private. The result opens with the link copied. **More options** takes what you have to the New file dialog.

## Actions

- **One file:** copy the link, or copy it as Markdown, HTML, an embed, a QR code or a direct download link. Ask for an answer, pin this version and read the answers. Open, download, rename, move, tag or star it. Change who can open it, set when the file ends, change its link or turn it off. Compare and bring back earlier versions, or move it to Trash.
- **Several files:** move, tag, download, copy links, change who can open them, set when they end, turn off or on, or move to Trash. The end of private files has the choice **Each link: 30 days** (the server's own length) where other files have **Never**.
- **A project:** open, rename, move, pin its tab, make a project inside it, or delete it while it is empty.
- **Keys:** find a key by name, see what it may do and when it was used, then turn it off or remove it.
- **Trash:** find a deleted file, restore, download or delete it permanently. Within ten minutes of the move, restoring is an Undo that brings its links back.
- **Connect a tool:** choose the tool, then run the one command where there is one, or make a key and copy what to paste. These are the steps of the Connect screen, with the same key. **Enter a code from your terminal** opens the page that approves one.

A change that deletes something, lets more people in or cuts off a link asks first. The question names every item, and says when pinned copies end with it. Setting a password asks for the password instead.

A change made here is the same change as one made in the library. If a file was changed somewhere else, nothing is overwritten and the palette says so.
