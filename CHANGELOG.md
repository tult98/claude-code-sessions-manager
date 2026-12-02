# Changelog

All notable changes to the "Claude Code Sessions Manager" extension (formerly "Hero Code") will be documented in this file.

## [0.0.39] - 2026-12-03

### Changed

- **In rex mode, a session's status is what Claude Code reports to rex.** Claude tells the
  terminal it runs in what it is doing, and rex keeps that report per window and pushes every
  change. The sidebar now shows it as is: working is Working, a permission prompt, a question
  or the folder-trust dialog is Waiting for input, a finished turn is Ready, an API error is
  Error, and a Claude that has not run a turn since it started or ran `/clear` is Idle (it used
  to show Ready). Measured against Claude's registry and transcript, which the sidebar already
  followed through file watching, rex has each change 0 to 550 ms earlier. A row falls back to
  the registry and transcript when rex has no report for its window, when the rex server is
  unreachable, when the report comes from another process than the one in Claude's registry
  (by pid, version and start time), and for every tmux or plain-terminal session. The
  extension keeps one connection to rex open for this and reads no status by spawning `rex`.
  Notifications are unchanged: they still fire on the registry and transcript, once per
  change, so a report and the registry agreeing a moment apart never announce a turn twice.

## [0.0.38] - 2026-12-03

### Changed

- **Rex mode keeps every Claude window in one dedicated rex session.** Windows used to go into
  one rex session per project folder. They now all go into a single session named `VS Code`,
  set by the new `heroCode.rexSessionName` setting, so you can collapse it in the Rex app and
  ignore it. Each window is labelled `Claude (<folder>) [<session id>]`, so the tab still shows
  its project, and it still starts in the project folder. The session is created on the first
  open and removed when its last window closes. A VS Code window only lists, and at activation
  only cleans up, the windows of its own folders, so it never closes another VS Code window's
  sessions. Windows created by 0.0.37 and earlier stay in their old per-folder sessions. They
  still show their status and can be opened from the sidebar while that folder is open, but no
  new window is created there. Close them in the Rex app once their Claude session is done.

### Fixed

- **The Rex app no longer posts its own notification for these sessions.** Claude Code reports
  its status to the terminal it runs in, and the Rex app turned every finished turn into a
  "claude-code - Done" banner. Clicking it opened the window in the Rex app, where it fought the
  VS Code terminal for the window and shook. Each window the extension creates is now muted in
  every connected Rex app (the app's Mute Tab), so only this extension's notification remains,
  and clicking it brings VS Code forward. Windows created by 0.0.37 and earlier keep notifying
  until you mute their tab in the Rex app. A Rex app that connects after a window was created
  does not know about the mute.

## [0.0.37] - 2026-12-03

### Fixed

- **The rex terminal in VS Code no longer draws at the wrong width.** Since 0.0.36 the terminal
  followed the Rex app's window size by overriding VS Code's terminal size, but VS Code ignores
  an override wherever it is larger than the panel and keeps one after it is cleared. With the app
  at 112x63 and a smaller panel, the program drew 112 columns into a narrower terminal: lines
  wrapped mid-word and redraws landed on the wrong rows. VS Code now takes the window when it
  attaches and whenever you type in it, and sizes it to the panel, as in 0.0.34. The Rex app
  shows the window letterboxed with a Take over badge while VS Code owns it. After taking the
  window back at a new size, the terminal repaints from the window's screen.
- **Resizing the panel resizes the rex window once.** Size changes are coalesced for 100ms and a
  size equal to the window's current size is never sent. A panel animation or window drag used
  to send one resize per step, each one a re-layout in the Rex app. The 0.0.35 width nudge stays
  gone.

## [0.0.36] - 2026-12-03

### Changed

- **The Rex app keeps its window size, and VS Code follows it.** The VS Code terminal used to
  take ownership of the rex window and resize it to the panel, which made the Rex app letterbox
  its view and visibly shake whenever VS Code resized or nudged the window. VS Code now only
  asks for ownership, which rex grants only while no client owns the window, so it sizes the
  window to the panel only when no app is showing it. While the app owns the window, the
  terminal is pinned to the app's size, panel resizes and typing in VS Code leave the window
  alone, and VS Code takes over sizing again if the app lets go.

### Fixed

- **A rex terminal still opens with a correct screen without resizing the window.** The width
  nudge added in 0.0.35 is gone. After the first paint drops output that arrived mid-paint, the
  terminal waits for the stream to go quiet, reads the screen again, and repaints only if it
  differs from what it painted.

## [0.0.35] - 2026-12-03

### Fixed

- **A rex terminal no longer opens with a garbled bottom of the screen.** Output that arrived
  while the first paint was in flight was thrown away, and part of it was newer than the painted
  screen. Programs that redraw only the cells that changed, like Claude's TUI, then drew the
  divider and status line on top of stale cells. When output was dropped during the paint, the
  terminal now nudges the window's width by one column and back, so the program redraws fully,
  and applies output again from the restored size onward.

## [0.0.34] - 2026-12-03

### Changed

- **Rex mode now opens a VS Code terminal attached to the session's rex window.** Output streams
  in live, keys and pastes go to the window, and resizing the panel resizes the window, so you
  can work with Claude without leaving VS Code. As with tmux, one terminal is open at a time and
  closing it only detaches: the window and its `claude` keep running and stay visible in the Rex
  app. When the Rex app takes the window over, the VS Code terminal follows the app's size until
  you type in VS Code again. If the rex server restarts, the terminal reconnects for up to 30
  seconds. The extension no longer switches the Rex app to the session on click.

## [0.0.33] - 2026-12-03

### Fixed

- **Rex mode could not find the `rex` CLI.** The Rex app only puts it on PATH inside its own
  terminals, so VS Code fell back to plain terminals silently. The extension now looks in the
  app's install folder and warns when `rex` is missing.

## [0.0.32] - 2026-12-02

### Changed

- **The experimental built-in session host is replaced by a rex mode
  (`heroCode.terminalMultiplexer: "rex"`).** Each workspace folder maps to a rex session named
  after the folder, and each Claude session is a window inside it. Clicking a row or **+**
  creates or focuses that window and shows it in the Rex app. No VS Code terminal opens.
  Stopping a session closes its window, and the rex session goes with its last window. It
  needs the `rex` CLI. A stored `builtin` value now behaves like `off`. The default (`auto`,
  tmux) is unchanged.

### Removed

- The built-in host and its native dependencies (libghostty-vt and node-pty).

## [0.0.31] - 2026-11-30

### Added

- **Experimental built-in session host (`heroCode.terminalMultiplexer: "builtin"`).** An
  alternative to tmux: the extension runs its own small background process that owns each
  session's pseudo-terminal and tracks its screen with libghostty-vt. Switching sessions
  restores the screen and the session you leave keeps working, and the terminal is an
  ordinary VS Code one, so text selects natively without holding Shift. It needs prebuilt
  native modules and currently works on Apple Silicon Macs only; elsewhere it falls back to
  one terminal per session. Sessions already running under tmux are not migrated. The
  default (`auto`, tmux) is unchanged.

## [0.0.30] - 2026-11-12

### Fixed

- **Headless runs no longer show up as sessions.** Hooks and scripts that call `claude -p`
  (a security-review hook, say) leave a transcript for every run, and each one appeared
  in the sidebar as an Idle row titled with its prompt. They are now left out. A session
  you resumed in the terminal after a headless start still shows.

## [0.0.29] - 2026-10-30

### Added

- **Idle sessions free their memory.** A session left at its prompt keeps its `claude`
  process and its MCP servers running, roughly 0.3 to 0.8 GB each. After
  `heroCode.idleSessions.stopAfterMinutes` (default 120) with no activity, the extension
  stops that process. The conversation is kept: the row turns Idle, and clicking it
  resumes the session. A session that is working, waiting for you, running a command,
  shown in the terminal, or in a terminal the extension didn't open is never stopped.
  Set the option to `0` to turn this off.

### Fixed

- **Long turns stay "Working".** A session working for more than five minutes, through a
  long build or test run say, used to show Ready in the sidebar while it was still busy.
  It now shows Working until the turn actually ends.

## [0.0.28] - 2026-10-30

### Fixed

- **Deleted, pinned and renamed sessions no longer revert.** VS Code could overwrite a
  change to the sidebar with an older copy when two saves landed a few milliseconds
  apart, so a deleted session could reappear, or a pin or a custom name could be lost.
  Saves now happen one at a time, so each one is kept.

## [0.0.27] - 2026-10-30

### Fixed

- **Deleted sessions stay deleted after reopening VS Code.** A session that had been
  `/clear`ed before its first conversation was saved could come back as one or more new
  rows after a window reload, because only its original id was marked deleted. Deleting a
  session now hides every conversation that came from it through `/clear`.

## [0.0.26] - 2026-09-27

### Changed

- **Renamed to Claude Code Sessions Manager** (formerly Hero Code). The extension id,
  settings (`heroCode.*`), pins, custom names and running sessions are unchanged, so
  existing installs carry straight over. The macOS notification helper is regenerated
  under the new name and the old one removed.
- Rewrote the README with an up-to-date feature tour and demo recordings.

### Fixed

- **Sessions parked on a permission prompt show "Waiting for input" again.** Newer
  Claude Code builds record the waiting state in their session registry before the
  pending tool call reaches the transcript, so those rows showed "Ready" and no
  needs-input notification fired. The registry's `waiting` status is now honoured.

## [0.0.25] - 2026-09-27

### Changed

- **A folder's trash icon now deletes every session in that folder.** It used to appear only
  when the folder had a Ready session, and it only removed those. It now shows whenever the
  folder has any sessions and removes all of them after one confirmation, which warns if any
  are still working. Pinned sessions are left alone. While a search or status filter is
  active, only the matching rows are removed. Transcripts stay on disk.

## [0.0.24] - 2026-08-25

### Fixed

- **`/clear` no longer splits a session into a new sidebar row.** Each launch-id → live-id
  hop is now recorded in `globalState` as it is observed, and every id is resolved back to
  the root of its lineage — so a session stays on the one row its terminal, pin and custom
  name are tracked under, however many times it is `/clear`ed, and across window reloads.
  Hops are merged onto a fresh read of the store before saving, so multiple VS Code windows
  no longer overwrite each other's lineage.

## [0.0.23] - 2026-08-20

### Fixed

- **A session shows "New session" right after `/clear` instead of its old title.** Once a
  process's live id diverged from its launch id, the row kept showing the pre-`/clear`
  title (or the process registry's name) until the new conversation produced a title of
  its own.

## [0.0.22] - 2026-08-20

### Fixed

- **The sidebar title now updates after `/clear`.** A session whose launch transcript had
  no title of its own — the common case right after `/clear`, when that transcript holds
  only the `/clear` command — was skipped before the live transcript (where the new
  conversation actually lives) was ever read, so the row kept a stale title or vanished.

## [0.0.21] - 2026-08-19

### Fixed

- **Deleting a session now removes it from the sidebar.** The trash icon previously only
  stopped the underlying `claude` process, leaving its transcript on disk — so the row
  reappeared on the very next scan. It now stops the process (if still running) and hides
  the row from the sidebar; the transcript file itself is left untouched on disk.
- **Drag-and-drop reordering works from anywhere on a row.** A drag previously only
  started from a tiny grip icon that was invisible until the row was hovered. The whole
  row is now the drag source.

## [0.0.20] - 2026-08-18

### Fixed

- **Clicking a notification now selects the session it was about.** Previously the
  terminal opened but the sidebar kept pointing at whatever was selected before — so
  the row you were sent to look at wasn't highlighted, and the "Send Selection to Claude
  Session" keybinding still targeted the old session. Native banners now click through
  to the specific session rather than only bringing the editor forward.
- Revealing a session no longer leaves it hidden: its folder group expands, a row behind
  "+N more" un-hides, a search or status filter that would exclude it is cleared, and the
  row is scrolled into view.

### Removed

- **The GUI chat window is gone.** Sessions are terminal-only now. The "Claude Chat"
  activity-bar view, the Claude Agent SDK engine behind it, and its settings
  (`heroCode.newSessionMode`, `heroCode.claudePath`, `heroCode.defaultModel`,
  `heroCode.defaultEffort`) have all been removed. Opening a session — from a click or
  from a notification's **Open** button — always reveals its terminal.

## [0.0.19] - 2026-08-18

### Fixed

- **Native notifications now carry the editor's icon.** They previously appeared under
  **Script Editor**, with its icon and a click that woke Script Editor instead of the
  editor you were trying to get back to. Clicking a banner now brings the editor forward.
- 0.0.18 claimed this fix but did not deliver it. Addressing the notification at the
  editor (`tell application id "…" to display notification`) does not run inside it —
  since macOS 10.14 Standard Additions are not injected into other processes, so the
  command silently executed in `osascript` as before. The only way to change the icon is
  for a real app bundle to post the notification.

### Added

- Banners are now posted by a small helper app, **Hero Code**, generated on first use
  into the extension's storage. It takes its icon from whichever editor is running it, so
  Insiders, VSCodium and forks each post as themselves.

### Notes

- **macOS registers the helper with notifications turned off.** The first time a banner
  would be posted, Hero Code asks you to allow notifications for it, with a button
  straight to the settings pane. Until that is allowed, banners will not appear — the
  one-time cost of getting the icon and click-through right.

## [0.0.18] - 2026-08-15

### Fixed

- **Native notifications now come from VS Code.** They previously appeared under **Script
  Editor**, with its icon and with a click that woke Script Editor instead of the editor
  you were trying to get back to — macOS credits a notification to whichever process
  posts it, and `osascript` was posting as itself. Banners are now addressed to the
  hosting app, so they carry its icon and clicking one brings VS Code forward. The app is
  detected at runtime, so Insiders, VSCodium and forks each post as themselves.
- macOS may ask once for permission for VS Code to control itself. If that is denied,
  notifications keep working exactly as before, under Script Editor.

## [0.0.17] - 2026-08-08

### Added

- **Notifications when a session needs you.** Hero Code now tells you when a session parks
  on a permission prompt or a question, when it finishes a turn, and when a turn errors —
  as a native notification when you've switched away from VS Code, and as an in-editor
  notification with an **Open** button when you haven't. Clicking **Open** reveals the
  sidebar and jumps straight to that session.
- **A count of what's waiting.** Sessions blocked on you show as a badge on the Claude
  Sessions activity-bar icon and as a status-bar item, so the signal is still there after
  a notification disappears. Both clear themselves the moment you answer.
- Sessions are now tracked in the background. Previously nothing was scanned unless the
  sidebar was open, so a session that started needing attention while it was closed went
  unnoticed until you looked.
- New `heroCode.notifications.*` settings covering which events notify
  (`onNeedsInput` / `onTurnFinished` / `onError`), how they're shown (`style`), whether to
  stay quiet while you're looking at VS Code (`whenFocused`), `sound`, and the `badge` and
  `statusBar` indicators. Turning all of them off restores the old zero-background-work
  behaviour.

### Changed

- "Finished" is detected from the transcript's own end-of-turn marker rather than from a
  busy→idle status flip, which happens several times *within* a single turn. When Claude
  writes an away-summary for the turn, that summary becomes the notification body.
- Sessions running in `auto` permission mode no longer notify for a long-running tool
  call. Claude approves its own tools there, so an outstanding call means "slow tool", not
  "needs you" — questions still notify. Controlled by
  `heroCode.notifications.ignoreAutoMode`.

### Notes

- On macOS, native notifications are posted through `osascript` and so appear under
  **Script Editor**. If no banner appears, allow notifications for Script Editor in
  System Settings → Notifications. Native banners can't be clicked back into VS Code —
  use the sidebar badge to get back to the session, or set
  `heroCode.notifications.style` to `toast`.

## [0.0.13] - 2026-07-14

### Added

- GUI chat window (opt-in). A new `heroCode.newSessionMode` setting (`terminal` by
  default, or `chat`) can open sessions in a docked chat view instead of a terminal. The
  chat is a dockable view — drag it to the Secondary Side Bar to keep it on the right. In
  chat mode, the "+" button and clicking an idle session open a single reusable chat view;
  switching sessions in the sidebar swaps which conversation it shows. Powered by the
  Claude Agent SDK, it streams responses, shows tool calls with Approve/Deny, lets you
  interrupt a turn, and loads a session's prior history when you switch to it. Sessions
  already running live in a terminal still open in a terminal.
- Redesigned the chat window to match the Claude design: a header with the session title
  and a live status pill, a composer with a rounded input, action icons, an orange
  accent Send button, and a model/mode/branch/context meta row. The transcript now
  renders full markdown (via react-markdown), collapsible per-tool cards (Read/Bash/Edit
  diff/Write/Todo/Subagent), an enhanced empty state, a streaming indicator, and a
  "Jump to latest" control.
- Recolored the chat window's remaining blue accents to the orange accent for a consistent
  look: the tool-running and todo spinners, the "Working" status pill, markdown links, and
  the permission-card Approve button are now orange (the sidebar's status colors are
  unchanged).

### Fixed

- Chat webview assets are now cache-busted per load, so a rebuilt bundle reliably
  refreshes instead of serving a stale cached copy.

## [0.0.12] - 2026-07-14

### Added

- Filter sessions by status. A row of multi-select chips (All / Working / Waiting / Idle /
  Error) sits under the search box; each chip shows a live count of matching sessions. Tap
  chips to show only those statuses — they combine with each other and with the text
  search. The filter is transient and resets when the panel is reopened.

## [0.0.11] - 2026-07-14

### Changed

- Sessions now hold a stable, newest-first position in the sidebar instead of reordering as
  they work. Rows are ordered by the session's creation time rather than its transcript's
  last-write time, so a working session no longer jumps to the top on every turn, and a
  session no longer moves when its process starts or stops. Status is still shown via each
  row's icon and label.

## [0.0.10] - 2026-07-04

### Changed

- The `heroCode.debugMode` hover tooltip (launch id / live id / PID) now shows when
  hovering anywhere on a session row and appears immediately, instead of only in the gaps
  between the row's icons/buttons and after the browser's tooltip delay. While debug mode
  is on, the row's other native tooltips are suppressed so they don't compete with it.

## [0.0.9] - 2026-07-04

### Changed

- Pinned sessions are now lifted into a single collapsible **Pinned** section at the top
  of the sidebar, directly below the search bar and above all folder groups, instead of
  floating to the top of their own folder. A pinned session is removed from its folder
  group while pinned and returns to it when unpinned. Pins from multiple workspace folders
  share the one Pinned section.

### Added

- New `heroCode.debugMode` setting: when enabled, hovering a session row shows a debug
  tooltip with its launch id, live id, and PID.

### Fixed

- Sessions no longer render as duplicate rows when several terminals resume the same
  session: every diverged live id (not just the winning process's) is now aliased, and
  the winning live process is picked deterministically (most-active: busy first, then
  most-recently updated) instead of depending on registry file read order.

## [0.0.8] - 2026-07-02

### Added

- Each session row now shows the git branch it is working on (from the transcript's
  per-entry `gitBranch` field) on its own line under the status. Useful in multi-repo
  workspaces to see at a glance which branch each session is on. Sessions in
  non-git directories show no branch.

## [0.0.7] - 2026-07-02

### Fixed

- Bound the `Shift+Cmd+C` / `Ctrl+Shift+C` shortcut to the view-container command
  (`workbench.view.extension.hero-code-sessions`) so the activity-bar icon tooltip
  shows the shortcut, e.g. "Claude Sessions (⇧⌘C)".

## [0.0.6] - 2026-07-02

### Added

- Keyboard shortcut `Shift+Cmd+C` (Mac) / `Ctrl+Shift+C` (Win/Linux) opens/focuses
  the Claude Sessions sidebar. Uses the auto-generated `hero-code.sessions.focus`
  command; overrides VS Code's default "Open New External Terminal" binding.

## [0.0.5] - 2026-07-02

### Changed

- Rewrote the README and Marketplace description to lead with what the extension is for:
  managing multiple Claude Code sessions at once with realtime status, one-click new
  sessions, and pin / rename / mark-done for keeping sessions organized.

### Added

- Added a Claude Sessions sidebar screenshot to the Marketplace listing.

## [0.0.4] - 2026-07-01

### Fixed

- Actively working sessions that had been `/cleared` no longer show as "Idle" with
  a stuck "New session" placeholder. When a cleared session's launch transcript was
  never written to disk, its live conversation is now surfaced on a single row that
  reflects the real status (Working / Waiting for input).
- Clicking such a row now opens its terminal instead of failing with "Could not
  locate the workspace folder for this session" — resume and workspace lookup follow
  the live session id while the row stays tracked under its stable id.

## [0.0.3] - 2026-07-01

### Fixed

- Running sessions no longer show as "Idle" after `/clear`. A session's terminal
  keeps running under a new session id when you clear it; the row now tracks that
  live session in place (keeping its pin, name, and position) instead of going idle
  and spawning a duplicate row.

### Changed

- Session status now comes from Claude Code's live process registry
  (`~/.claude/sessions`) — Working / Waiting for input / Idle — which is more
  accurate and avoids transcript lag. Freshly cleared sessions with no messages
  yet are not listed.

## [0.0.2] - 2026-07-01

### Changed

- Replaced the Marketplace icon with a higher-resolution version.

## [0.0.1] - 2026-07-01

### Added

- Sessions sidebar (Claude Sessions activity bar view) for browsing Claude Code sessions.
- `Hero Code: Send Selection to Claude Session` command, bound to `ctrl+alt+k` (`alt+cmd+k` on macOS).
