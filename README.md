# Claude Code Sessions Manager

**Run many Claude Code sessions side by side — and always know which one needs you.**

A sidebar for VS Code that shows every Claude Code session in your workspace with its live
status, switches between them instantly in a single terminal, and taps you on the shoulder the
moment one is waiting on a permission prompt or a question.

> Formerly **Hero Code**. Existing installs update in place and keep their settings, pins and names.

![Claude Code Sessions Manager: start a session, switch between sessions in one terminal, and jump to the one waiting for input](media/demo/demo.gif)

## Why

Once you have more than one Claude Code session going, you're juggling terminal tabs,
re-reading scrollback to remember what each one was doing, and discovering ten minutes too
late that one of them has been sitting on a permission prompt. This extension turns those
sessions into one live dashboard next to your code.

## Features

### Every session, with a live status

Sessions are grouped by workspace folder and show what they're doing right now:
**Working**, **Waiting for input**, **Ready**, **Idle** (no live process) or **Error**,
along with the latest activity (`Edit · server.js`) and how long ago it happened. Status
comes straight from Claude Code's own session registry and transcripts, so it updates as
soon as Claude does. Filter by status or search by title to find a session in a long list.

![Filtering sessions by status and searching](media/demo/filter.gif)

### Switch sessions instantly, in one terminal

Click a row to open its session, or click **+** on a folder to start a new one. Sessions
run inside a private tmux server, so one terminal switches between all of them instantly and
the session you leave keeps working in the background. Your own `~/.tmux.conf` is never
loaded. Without tmux, each session gets its own integrated terminal. Resuming a finished
session runs `claude --resume` for you.

**Rex mode.** Set `heroCode.terminalMultiplexer` to `rex` to host sessions in
Rex instead of tmux. Every Claude session is a window in one dedicated rex session, named
`VS Code` by default (`heroCode.rexSessionName`), and each window is labelled
`Claude (<folder>) [<session id>]`. Collapse that session in the Rex app to keep it out of the
way. Clicking a row or **+** creates the window if needed and attaches the VS Code terminal to
it, as with tmux: you see its output and type into it there, and closing the terminal leaves the
window running. The same window stays open in the Rex app. VS Code sizes the window: attaching
or typing in the VS Code terminal takes the window and fits it to the panel, so the program
always draws at the terminal's width. While VS Code owns the window, the Rex app shows it
letterboxed with a **Take over** button. If you take it over in the app, the VS Code terminal
keeps its own size and shows the window at the wrong width until you type in it again. Each
new window's tab is muted in the Rex app, so the app doesn't post its own "Done" notification
on top of this extension's (unmute it from the tab's menu if you want both). In rex mode a
session's status is the one Claude Code reports to its rex window, pushed by rex as it changes:
working is **Working**, a permission prompt, question or folder-trust dialog is **Waiting for
input**, a finished turn is **Ready**, an API error is **Error**, and a Claude that has not run a
turn since it started or ran `/clear` is **Idle**. When rex has no report for a window, or the
report is from another process than the one in Claude's registry, the status comes from the
registry and transcript as usual. Notifications still fire on the registry and transcript, once
per change. It needs the `rex` CLI. Sessions already running under tmux aren't migrated.

![Switching between sessions in a single terminal](media/demo/switch.gif)

### Never miss a prompt

You get a notification when a session hits a permission prompt or asks a question, and
optionally when it finishes a turn or errors. While you're in VS Code it's an in-editor
notification with an **Open** button that jumps to the session. Once you've switched away,
it's a native macOS banner that clicks straight back into it. A badge on the activity-bar
icon and a status-bar item count the sessions waiting on you.

![A session waiting for input raises a notification that opens it](media/demo/notify.gif)

### Stay organized

**Pin** the sessions you care about to the top, **rename** them to something you'll
recognize, **drag** to reorder, and **delete** a session, or every session in a folder, when
you're done with it. Rows stay put through `/clear`: a cleared session keeps its row, pin
and name.

![Pinning and renaming a session](media/demo/organize.gif)

### Send code to the right session

Select code and press `alt+cmd+k` (`ctrl+alt+k` on Windows/Linux) to mention it
(`@src/server.js#L12-17`) in the session selected in the sidebar, not just whichever
terminal happens to have focus. With nothing selected, it mentions the whole file.

![Sending an editor selection to a Claude session](media/demo/mention.gif)

## Getting started

1. Install [Claude Code](https://claude.com/claude-code) and make sure `claude` runs in
   your terminal. Install `tmux` too (`brew install tmux`) for instant switching.
2. Install this extension and open the **Claude Sessions** view from the activity bar
   (`shift+cmd+c` / `ctrl+shift+c`).
3. Press **+** next to a folder to start a session, or click an existing one to open it.

Requires VS Code 1.90 or later.

## Settings

| Setting                                  | Default               | Description                                                                         |
| ---------------------------------------- | --------------------- | ----------------------------------------------------------------------------------- |
| `heroCode.terminalMultiplexer`           | `auto`                | `auto` hosts sessions in a private tmux server; `rex` runs each Claude session as a window in one dedicated Rex session, attached to the VS Code terminal and also visible in the Rex app; `off` uses one terminal per session. |
| `heroCode.rexSessionName`                | `VS Code`             | In rex mode, the Rex session that holds every Claude session's window.              |
| `heroCode.tmuxPath`                      | _(auto-detect)_       | Absolute path to `tmux`.                                                            |
| `heroCode.notifications.enabled`         | `true`                | Master switch for notifications.                                                    |
| `heroCode.notifications.onNeedsInput`    | `true`                | Notify when a session waits on a permission prompt or question.                     |
| `heroCode.notifications.onTurnFinished`  | `true`                | Notify when a session finishes a turn.                                              |
| `heroCode.notifications.onError`         | `true`                | Notify when a turn fails.                                                           |
| `heroCode.notifications.style`           | `auto`                | `auto`, `banner` (native macOS) or `toast` (in-editor).                             |
| `heroCode.notifications.whenFocused`     | `suppress-if-visible` | Whether to notify while VS Code is focused.                                         |
| `heroCode.notifications.sound`           | `false`               | Play a sound with native banners.                                                   |
| `heroCode.notifications.ignoreAutoMode`  | `true`                | In `auto` permission mode, don't treat a long-running tool as needing input.        |
| `heroCode.notifications.badge`           | `true`                | Badge on the activity-bar icon with the number of sessions waiting.                 |
| `heroCode.notifications.statusBar`       | `true`                | Status-bar item with the number of sessions waiting.                                |
| `heroCode.idleSessions.stopAfterMinutes` | `120`                 | Stop a session's `claude` after this many idle minutes to free memory; click to resume. `0` turns it off. |
| `heroCode.debugMode`                     | `false`               | Show launch id / live id / PID in a tooltip on each row.                            |

## Development

```bash
npm install
npm run compile      # bundle the extension + webview into dist/
```

Press **F5** in VS Code to launch an Extension Development Host with the extension loaded.

| Script                | Description                                    |
| --------------------- | ---------------------------------------------- |
| `npm run compile`     | Bundle the extension with esbuild.             |
| `npm run watch`       | Rebuild on change (used by the F5 build task). |
| `npm run package`     | Production (minified) bundle.                  |
| `npm run check-types` | Type-check with `tsc --noEmit`.                |
| `npm run lint`        | Lint `src` with ESLint.                        |
| `npm run demo`        | Re-record the README demo GIFs (macOS; uses real Claude turns). |

Package a `.vsix` with `npx vsce package`.

## Release notes

See [CHANGELOG.md](CHANGELOG.md).
