# dsh-bilibili-live

English | [中文](README.zh.md)

A Bilibili live panel for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
It docks in the right sidebar, plays up to nine live rooms at once inside one tab,
draws realtime danmaku over the video, and shows which of the streamers you follow are live.

![The panel with two live rooms in a grid, and the live-now entry with streamer avatars in the session header](docs/preview.svg)

## What it does

- **One tab, up to nine rooms.** The grid layout switches between one, two, and three
  columns; each cell has its own independent video, danmaku layer, volume, and quality menu.
  Cells below about 260×200 px collapse to a compact mode that keeps only the picture and a
  `⋯` button, so a nine-way grid stays watchable.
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

## Where it appears

- **Right sidebar** — a tab named `B站直播` (Bilibili live). It opens docked by default; you can
  float it, drag it, and resize it. Closing the tab leaves a card in the sidebar's guide page so
  you can reopen it.
- **Session header** — the `看直播` button and the live streamer avatars, to the right of the
  session title.

## Using it

1. Type a room number (for example `6`) and press play, or click a streamer avatar in the
   session header.
2. Click `+ 新开一路` to add a cell; each cell takes its own room number.
3. To get original quality, real nicknames, and to send danmaku, click the account button in the
   panel toolbar and scan the QR code with the Bilibili app.
4. Hover over a playing video to see its title, status, and stream details at the top of the
   picture.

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
- **Not affiliated with Bilibili.** This is an unofficial fan tool. It reads public pages with
  your own logged-in account and does not record or redistribute broadcasts.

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
node dev/selfcheck-http.mjs      # Host routes driven through a fake ctx: auth, streaming, cache
node dev/selfcheck-client.mjs    # Client registration contract, grid geometry, danmaku lanes
node dev/selfcheck-danmaku.mjs   # WBI signing, packet framing, decompression, normalization
node dev/selfcheck-hub.mjs       # danmaku connection lifecycle against a fake WebSocket
```

Add `--network` to the `bili` and `danmaku` scripts to also exercise the real Bilibili endpoints.

## License

[MIT](LICENSE). Bundled and depended-upon third-party code is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
