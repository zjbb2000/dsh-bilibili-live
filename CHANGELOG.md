# Changelog

Notable changes to `dsh-bilibili-live`. The plugin follows semantic versioning.

## 1.6.1

- **Fixed:** on the home page the "看直播" button and streamer avatars overlapped the sidebar's
  expand button in the top-right corner. The home entry is an absolutely positioned layer, unlike
  the conversation page's flex item, so it now stops at `right: 48px` — clear of the expand button
  (whose left edge is 40px from the right) with an 8px gap. The conversation page was unaffected.

## 1.6.0

- **New:** the "看直播" button and the live streamer avatars now also appear in the top-right
  corner of the home page, matching the conversation page. The same component backs both seats:
  click to open/focus the panel, click an avatar to start that room, hover to see all live
  followed streamers, and drag an avatar onto the conversation to use it as a wallpaper.

## 1.5.1

- **Fixed:** the two controls in a floating window's title bar (the danmaku toggle and `×`) did
  not respond. The title bar handled `pointerdown` with an unconditional `preventDefault()` and
  `setPointerCapture()`, which swallowed the buttons' clicks; pointer capture also redirected the
  following `pointerup`/`click` to the bar itself. Controls are now excluded from dragging by a
  `data-dshfw-control` marker, the bar no longer prevents the default at that stage, and pointer
  capture is taken only once a drag has actually moved more than 3 px.
- **Fixed:** a floating window's danmaku button labelled itself from a hardcoded `true` instead of
  the stored preference, so it could read "on" while danmaku was off. It now initialises from the
  real value.

## 1.5.0

- **New:** every cell — including when only one room is open — carries the same drag handle.
- **New:** drag a cell's handle onto the conversation and the room becomes a floating window at
  the drop point (about 320×230, up to nine at once). Each window is draggable by its title bar
  and keeps its own danmaku, danmaku toggle, danmaku box and close button, playing from its own
  stream so it survives the sidebar being closed. Dropping the handle back inside the panel still
  reorders the grid.
- **Changed:** audio de-duplication now covers the panel, the wallpaper and every floating
  window, so one room never plays twice at once. It still only ever toggles `muted`, never the
  volume you set.

## 1.4.0

- **New:** send danmaku while a stream plays as the conversation background, from the badge,
  without switching back to the sidebar.

## 1.3.1

- One-click mute across several rooms, automatic grid arrangement, and drag-to-reorder, each
  reusing the same cell objects so a playing picture never blinks.

## 1.0.0

- First release: right-sidebar panel, up to nine rooms in one tab, realtime danmaku, QR sign-in,
  followed streamers with live avatars, and replays for rooms that are not live.
