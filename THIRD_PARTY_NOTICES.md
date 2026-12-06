# Third-party notices

This package is MIT-licensed (see [LICENSE](LICENSE)). It vendors or depends on
the following third-party components.

## hls.js 1.7.4 — Apache License 2.0

Vendored verbatim as `assets/hls.min.js` and served at runtime from the plugin's
own `/bili-live-api/asset/hls.min.js` route (it is **not** loaded from a CDN).
Copyright (c) 2017 Dailymotion.

The full license text of the distributed build is kept beside the file at
`assets/hls.js.LICENSE`. Apache License 2.0:

```
Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

`assets/hls.min.js` is included unmodified. Do not edit it; replace it with a
new upstream build and keep its `hls.js.LICENSE` alongside.

## qrcode 1.5.4 — MIT

Installed as a normal dependency (`qrcode@^1.5.4`), used on the Host half only to
render the login QR code as a data URL. Copyright (c) 2012 Ryan Day.

MIT-licensed; the license text is the same as this package's [LICENSE](LICENSE)
with that copyright holder.

## Bilibili

This package is an unofficial, non-commercial fan tool. It is not affiliated
with, endorsed by, or supported by Bilibili. It talks to Bilibili's public web
API and media CDNs exactly as the Bilibili web page does, on behalf of the user's
own logged-in account. Bilibili may change those endpoints at any time, and
network anti-abuse checks can make a request fail.
