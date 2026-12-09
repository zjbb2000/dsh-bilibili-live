# dsh-bilibili-live

English | [中文](README.zh.md)

A Bilibili live panel for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
It docks in the right sidebar, plays up to nine live rooms at once inside one tab,
draws realtime danmaku over the video, and shows which of the streamers you follow are live.

![The panel with two live rooms in a grid, and the live-now entry with streamer avatars in the session header](docs/preview.svg)

## What it does

- **One tab, up to nine rooms, with the arrangement following the count.** One room fills the
  panel; **two rooms stack as two rows**; three to six use two columns; seven to nine use three.
  Nothing to choose, and it does not jump around while you drag the sidebar. Each cell has its
  own video, danmaku layer, volume, and quality menu. **Drag the narrow handle at the top of a
  cell to reorder**, effective immediately — reordering reuses the same cell objects, so a
  playing picture never blinks. Cells below about 260×200 px collapse to a compact mode that
  keeps only the picture and a `⋯` button, so a nine-way grid stays watchable.
- **Realtime danmaku.** The Host keeps exactly one upstream WebSocket per room and fans it out
  to every viewer over SSE, so several cells watching the same room share one connection.
  Comments, gifts, guard purchases, and super chats are rendered; the layer can be turned off,
  and it stays off across reloads.
- **Sign in by QR code.** After signing in you get the original quality ceiling of your own
  account, real nicknames in danmaku, and the ability to send danmaku. Credentials go only into
  DSH's credential store (`ctx.credentials`) — never into the plugin config or `localStorage`.
- **Followed streamers.** The session header gets a `看直播` entry plus avatars of the
  streamers you follow who are live right now (refreshed every minute, and immediately when you
  hover or sign in). Click an avatar to start watching it in the panel; hover the entry for the
  full list, grouped into live, rerun, and offline.
- **Rooms that are not live.** A room with no live stream plays that streamer's most recently
  published replay as on-demand video, instead of showing an error.
- **One button to mute everything.** With several rooms open, `一键静音` mutes all of them at
  once and clicking it again restores them. It only touches mute, never the volume you set, so
  each room comes back at its own level. To hear just one room, use that cell's own volume or
  speaker; there is no extra "which one do you hear" mode.
- **Drag an avatar onto the conversation.** Dropping a live streamer avatar from the session
  header onto the chat area plays that room behind the whole interface, like a wallpaper: the
  sidebar and composer become translucent and a radial scrim keeps the centre readable. A
  permanent badge offers `关闭背景`, a volume slider and a mute toggle. The room **plays with
  sound**, because a live stream you deliberately dragged in is something you want to hear. If
  the browser blocks autoplay with audio, the picture starts muted instead and the badge turns
  into a red `🔇 开声音` button — clicking it unmutes inside a user gesture.
  **You can send danmaku from the background too.** When signed in, the badge carries a small
  `发弹幕…` box that posts to the room playing behind the conversation — no need to switch back
  to the sidebar. Press Enter to send; a failed send keeps your draft.
- **Drag a cell onto the conversation to float it.** Every cell — including when only one room is
  open — has the same narrow handle on top. Drag that handle out of the sidebar and onto the
  conversation, and the room becomes a **small floating window** at the drop point: about
  320×230, free to move anywhere by its title bar, keeping everything — danmaku, the danmaku
  toggle, its own `发弹幕` box, and a close button. Up to **nine** can float at once, each
  independent of the sidebar: close the panel and they keep playing. Dropping the handle back
  inside the panel still just reorders the grid, as before.
- **The agent can see the panel.** Two tools read and drive what is on screen:
  `bili_panel_watch` reports which rooms are open and how lively each of them is,
  `bili_panel_cut` asks the panel to move its focus. They read the live UI state rather than
  the catalog, so "which of the rooms I am watching is busiest" becomes answerable.

## Where it appears

- **Right sidebar** — a tab named `B站直播` (Bilibili live). It opens docked by default; you can
  float it, drag it, and resize it. Closing the tab leaves a card in the sidebar's guide page so
  you can reopen it.
- **Session header and home page top-right** — the `看直播` button and the live streamer avatars,
  in the same place and with the same behavior on both.

## Using it

1. Type a room number (for example `6`) and press play, or click a streamer avatar in the
   session header.
2. Click `+ 新开一路` to add a cell; each cell takes its own room number.
3. To get original quality, real nicknames, and to send danmaku, click the account button in the
   panel toolbar and scan the QR code with the Bilibili app.
4. Hover over a playing video to see its title, status, and stream details at the top of the
   picture.
5. With more than one cell open, `一键静音` mutes every room at once; click it again to restore
   them. To hear a single room, use that cell's own controls.
6. Drag the narrow handle at the top of a cell to reorder the grid — that works with one room
   open too, and the handle is also the way to float a room (next step).
7. Drag a streamer avatar from the session header onto the conversation to use that room as a
   background.
8. When signed in, type into the `发弹幕…` box on the background badge and press Enter to send a
   danmaku to that background room.
9. Drag a cell's handle onto the conversation instead: it becomes a floating window there, which
   you can move by its title bar and close with `×`.

## Requirements and limitations

- **Video is proxied through the local Host.** The panel never loads media from a CDN directly;
  it is fetched by the Host and streamed to the page over a loopback route that requires the DSH
  browser session cookie. Playing several rooms at once uses the corresponding share of
  bandwidth.
- **Verified on macOS only.** AVC + fMP4 + hls.js is the cross-platform baseline and HEVC is used
  only when the running browser reports support, but Windows and Linux have not been tested by
  the author.
- **Replays depend on the streamer.** A replay plays only if that streamer published one; Bilibili
  only produces replay videos when the streamer allows it. Replay playback has no danmaku.
- **Bilibili can change or throttle its endpoints.** Search and follow requests can be rejected by
  Bilibili's anti-abuse checks; when that happens the panel says so instead of failing silently.
- **The background layer mounts on `document.body`.** It has to: the host's overlay container
  carries `z-index:20` with `position:absolute`, which creates a stacking context, so a negative
  z-index placed inside it cannot reach behind the UI and would cover the entire interface
  instead. The cost is that these nodes sit outside React's tree, so the plugin removes them
  itself on unmount (covered by a self-check).
- **The background and the sidebar panel each open their own stream.** The same room is decoded
  twice, so bandwidth and decoding both double. The background keeps playing after the panel is
  closed, which is the deliberate trade. To avoid double audio, while the background plays a room
  the panel's cell for that same room is muted automatically (via `muted`, never by changing the
  volume you set).
- **Not affiliated with Bilibili.** This is an unofficial fan tool. It reads public pages with
  your own logged-in account and does not redistribute broadcasts.

## Which plugins it coexists with

This plugin mounts under the id `dsh-bilibili-live`. Two plugins have similar names but different
mount ids, so they can be installed alongside it:

- `dsh-bili-danmaku-lite` (danmaku only, no picture);
- `kirako1/dsh-bili-live` (lets an agent tour streams and take notes).

Those two cannot be installed together: both mount as `bili-live`.

## Install

Requires DSH `>=0.2.2-rc.5`.

From npm, into the current profile:

```sh
dsh plugin add dsh-bilibili-live
```

Or install a checkout as a local bundle — **Plugins** → **Add plugin** → the package directory.

## Development

The Bilibili protocol layer (`bili.js`) and the client renderer are covered by offline
self-checks that need no network and no running GUI:

```sh
node dev/selfcheck-bili.mjs      # request headers, quality pick, manifest rewrite, follow/replay parsing
node dev/selfcheck-http.mjs      # Host routes, panel sync and the agent tools through a fake ctx
node dev/selfcheck-client.mjs    # Client registration, grid geometry, danmaku lanes, follow prefs
node dev/selfcheck-danmaku.mjs   # WBI signing, packet framing, decompression, normalization
node dev/selfcheck-hub.mjs       # danmaku lifecycle and the heat ring against a fake WebSocket
node dev/selfcheck-director.mjs  # every follow rule: warm-up, hysteresis, cooldown, anchor
```

Add `--network` to the `bili` and `danmaku` scripts to also exercise the real Bilibili endpoints.

`pnpm run check` runs all six in order. Every change should leave them green: the last
section of `selfcheck-client.mjs` is a release gate covering name consistency, packaging
and documentation, and it stays deliberately red while the account placeholders in
`package.json` are unfilled. See [RELEASING.md](RELEASING.md) for the release steps and
[CHANGELOG.md](CHANGELOG.md) for what changed in each version.

## License

[MIT](LICENSE). Bundled and depended-upon third-party code is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
