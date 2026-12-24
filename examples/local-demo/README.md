# Local demo

Runs the server on your computer with three made-up files, a private link and a pinned draft. One
command starts it and one removes everything it made.

You need Git, OpenSSL and Docker with Compose. The first run downloads the Node image and the npm
packages.

```bash
git clone https://github.com/anvilnine/artifacts artifacts-demo
cd artifacts-demo
bash examples/local-demo/demo.sh
```

It prints the dashboard address with a login, and these links:

| Link | What it shows |
|---|---|
| Private link | The current draft of a print queue. Pickup is at 16:30. |
| Pin | The draft before it. Pickup is still at 16:00. The pin ends after seven days. |
| Markdown | Pickup notes with a table and a checklist |
| Zipped site | A small shop page made of four files |

This demo serves files and the dashboard from one address. While you are signed in, a script in a file
can read your private files as you. Add only files you trust. A server you keep should have
[an address of its own for files](../../SECURITY.md).

Things to try:

- Open the private link in a private window. The browser drops `?k=…` from the address bar. Paste that
  short address into another browser and you get a 404.
- In the dashboard, open the print queue, choose **Replace content** and reload both links. The pin stays
  as it was.
- Open **Connect** in the dashboard and let an agent publish something.

## Start it again

Run the same command. Your edits, the password and the links stay. It restarts the server, and it is
also how you start the demo after a reboot.

If port 3210 is taken, the script says so and changes nothing. Pick another one:

```bash
DEMO_PORT=3211 bash examples/local-demo/demo.sh
```

Give the same port the next time. The links it printed contain the port.

## Remove it

```bash
bash examples/local-demo/demo.sh down
```

This deletes the container, its network, its images and every file in the demo, including ones you
added. Docker's build cache and this folder stay.

## What it leaves alone

The demo has its own Compose file and project, `dropkiln-demo`, and its own volume. Its image holds the
app's own folders and the samples. Your `docker-compose.yml`, `.env` and data stay out of it, so you can
run it from the folder of a real install. It listens on `127.0.0.1` only, so
other devices cannot open it. If Docker already has something else under the
demo's name, the script stops.

If you open your own install at `127.0.0.1` too, signing in to the demo signs you out there, because
browsers share cookies between ports. Nothing else changes. Sign in again, or open the demo in a private window.

Pages in the viewer frame ask Google Fonts for a typeface, on a real install too. Without a
connection they use a system font.

Tested on macOS with Docker Compose 2.40. Linux and Windows are untested.

For a server you keep, follow the [quick start](../../README.md#quick-start).
