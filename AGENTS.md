# 交接说明 · dsh-bilibili-live

> 面向下一轮对话：继续优化 / 准备发布。
> 本文只记录**当前事实**与下一步必做项，历史方案见工作区根目录的 `dsh-bili-live-plan.md`，竞品调研见 `bili-live-competitor-research.md`。

## 1. 一句话现状

插件在 DSH 右侧栏停靠一个 B 站直播面板，同 tab 最多 9 路宫格；所有功能已按用户验收通过，代码可运行、自检基本全绿，**唯一阻塞发布的是 `package.json` 里的 `GITHUB_USERNAME` 占位符**。当前版本 `1.3.1`（已装进 profile，运行中 `/ping` 返回该版本）。

发布定位见 README 首段：宫格 / 实时弹幕 / 扫码登录 / 关注主播 / 未开播播回放 / 拖头像当壁纸 / 一键静音。

## 2. 目录与职责

| 文件 | 职责 |
|---|---|
| `index.js` | Host 半：`webServer` + `connection` 注入；HTTP 路由 `/bili-live-api/*`；SSE 弹幕；模型工具；面板状态；凭据。导出 `name = 'dsh-bilibili-live'`。 |
| `client.js` | Client 半 (`__ModuleLoader__.load({ id: 'dsh-bilibili-live' })`)：宫格、播放器、弹幕渲染、关注栏、壁纸层、拖拽排序、模型工具消费。约 4155 行，多数为注释与离线自检钉死的纯逻辑。 |
| `bili.js` | B 站协议纯函数：请求头、取流、画质、WBI 签名、关注/回放解析。 |
| `danmaku.js` | Host 弹幕中枢：一房间一上游 WS → 多订阅者 SSE；含热度环。 |
| `director.js` | 仅剩 `resolveAnchor(cells, raw)`：把格 id (`c1`) 或房间号解析成房间号。曾经的自动导播已删除。 |
| `assets/hls.min.js` | 本地投放的 hls.js（宿主不会把 `./assets/*.js` 当图片投放）。 |
| `dev/selfcheck-*.mjs` | 7 个离线自检，见 §5。 |
| `cordis.patch.yml` | 唯一 patch 行：`id`/`name` 都是 `dsh-bilibili-live`。 |
| `locale/{zh,en}.json` | `meta.title/description/detail`，Plugin Manager 显示用。 |
| `docs/DETAIL.md` | 单图详情文档，必须保持一行。 |

## 3. 已验收功能（勿在优化中悄悄回退）

1. **九路宫格，排布随格数自动**：1=全尺寸；2=上下两行；3~6=两列；7~9=三列。已删布局选择器与 localStorage 偏好，工具栏只显示当前列数（`autoCols` in client.js）。
2. **拖拽排序**：每格顶部 8px 把手发起拖动，整格接收落点；`moveItem` 纯函数；重排复用同一批 cell 对象（key = `cell.id`），**播放器不重建、画面不黑**。
3. **一键静音**：仅多路时出现；把所有路 `video.muted` 一起切换，再点恢复；**不碰 `volume`**，恢复后各路回到各自音量；不持久化（重启默认有声）。焦点不再联动声音。
4. **拖头像当壁纸背景**：会话标题栏在播主播头像可拖到对话页；媒体层自建 `<video>`、自己取流（面板关掉仍播）、默认有声；挂 `document.body` 且 `z-index:-2`（宿主 `shell.overlay` 容器自带 `z-index:20` 会建立层叠上下文，负 z-index 放进去会**盖住整个界面**，这是硬约束）；通过 `theme.overrideTokens` 让外壳半透明；徽标有音量/静音/铺满切换/关闭；自动播放被拦时静音重试并给「开声音」按钮。
5. **模型工具**：`bili_panel_watch`（只读面板状态）/ `bili_panel_cut`（排队切焦点）。Host 侧把格 id 解析成房间号后暴露 `focusedRoom`。
6. **弹幕**：Host 一条 WS/房间，SSE 广播；多格同房间共享连接；评论/礼物/舰长/SC；开关持久化。
7. **扫码登录**：凭据只进 `ctx.credentials`（`bili-live/session`），绝不进 config/localStorage；登录后原画上限、真实昵称、发弹幕。
8. **关注主播**：会话标题栏入口 + 最多 5 个在播头像 + 悬停全部列表；点头像直接开播（复用空闲格）。
9. **未开播播回放**：取流返回 offline → 调 `/replay` 播该主播最近发布回放。
10. **完全没有的功能（用户要求一期不加）**：画中画、录制。`client.js` 里相关字样已清零，自检会抓回退。

## 4. 关键约束 / 不要重犯的坑

- **身份四处一致**：`package.json name` = `cordis.patch.yml id/name` = `client.js __ModuleLoader__.load id` = `index.js export const name`。`localStorage` 键（`dsh-bili-live.*`）与凭据键（`bili-live/session`）故意不随包名改，改了会丢用户偏好和登录态。
- **宿主路由只收 GET/HEAD**：POST 会在到达 handler 前 405；所有 Host API 用 GET + query。
- **鉴权复用 `ctx.connection.requestRejection()`**：不要自造令牌；取不到 connection 时一律拒绝（返回 401），绝不能变成开放代理。
- **B 站必须代理**：请求头按通道分裂（app/web），媒体经本机 Host 回环；`hls.js` 必须走自建 `/asset/hls.min.js` 路由。
- **静音 ≠ 改音量**：`video.muted` 与 `volume` 正交。上一版用 `volume × 0.12` 压低 + `volumechange` 回写，导致音量被永久改小；现在任何"压低/静音"都只写 `muted`。
- **拖拽必须查 `draggingRoom`**：宿主也有附件拖放，没有内部拖动时一律放行，不 `preventDefault`。
- **`/ping` 版本自刷新**：`pluginVersion()` 每 60 秒读一次 `package.json`，不要改回硬编码常量（发版后会说谎）。

## 5. 验证方式

```bash
cd /Users/guozijie/Documents/deepseek-harness/default-workspace/dsh-bili-live
NODE=/Users/guozijie/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node
for f in dev/selfcheck-*.mjs dev/stress-manifest.mjs; do $NODE "$f" || break; done
curl -sS http://127.0.0.1:<当前GUI端口>/bili-live-api/ping   # 期望 version = package.json
```

当前结果（2026-12-08）：6 个脚本「全部通过」；`selfcheck-client.mjs` 有 **2 项失败且均为已知发布待办**，不是代码缺陷：

```
✗ author 已填（不是占位符） → GITHUB_USERNAME
✗ repository / homepage 指向真实地址（不是占位符） → https://github.com/GITHUB_USERNAME/dsh-bilibili-live#readme
```

改完 `package.json` 这 4 个字段（`author`、`homepage`、`repository.url`、`bugs.url`）后应全绿。

## 6. 发布清单（按顺序）

1. **补真实仓库信息**：`package.json` 的 `author` / `homepage` / `repository.url` / `bugs.url` 中 `GITHUB_USERNAME` 替换成真实 GitHub 用户名 → 跑自检确认 7/7 全绿。
2. **npm 包名检查**：`dsh-bilibili-live` 目前 npm 上是 404（名字可用）；注意不要误用 `dsh-bili-live`（已被 danmaku-lite 旧包占用，未 deprecated）。发布前再查一次。
3. **打 tag / 发布**：`git tag v1.3.1`（或先升版本再 tag），`npm publish`（package.json `files` 已列全运行时文件；`dev/` 不随包分发）。
4. **目录收录**：awesome-dsh-plugin 的 `plugins.json` 目前没有本插件条目；发布后提 PR 收录（README 已有中英描述、安装命令、截图、能力红线）。
5. **安装路径**：`dsh plugin add dsh-bilibili-live`；本地开发仍是 profile 里 `link:` 到工作区，修改后 `plugin_manager` 关/开 `include:dsh-bilibili-live` 重载。
6. **重载提醒**：Client 半改动需要 `pnpm run dev:web` 在跑才会自动更新；否则需在 GUI 里刷新页面。Host 半改动用 plugin_manager 关/开重载。

## 7. 提交历史（最近）

```
effa917 M10: 一期上线去掉画中画与录制（按钮与功能全删）
9725e86 M9: 面板排布自动化、一键静音、拖拽排序
a8763c3 M8: 背景播放没有声音 —— 默认静音是我设计错了
2ec8dee M7: 修三个 bug、跟播改为完全手动、拖头像做壁纸背景
756ff28 M6: 命名对齐、导播跟播、系统画中画、本地录制、面板感知工具
```

本文已提交；提交后工作树干净（`git status` 无输出）。
