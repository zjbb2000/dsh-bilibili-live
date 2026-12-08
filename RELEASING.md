# 发布操作说明（维护者用）

这份文件写给仓库维护者，不随 npm 包分发。目标：拿到 GitHub 账号后，**5 步、没有需要再改的占位符**。

## 0. 当前状态（已就绪）

打包与工程质量已经全部验证过，**唯一剩下的是账号信息**：

| 项 | 状态 |
|---|---|
| `pnpm pack` | ✅ 出包 `dsh-bilibili-live-1.5.1.tgz`，17 个条目，`dev/` 与 `node_modules/` 未泄漏 |
| 离线自检 | ✅ 421 项断言，仅 2 项「占位符未填」**故意红**（拦着别把 `GITHUB_USERNAME` 发出去） |
| `engines.dsh` | ✅ `>=0.2.2-rc.5`，与实测的宿主版本 `0.2.2-rc.5` 吻合 |
| 名称一致性 | ✅ `package.json name` = patch `id/name` = client loader `id` = Host 导出 `name` |
| 详情图 / 图标 / 双语 README / CHANGELOG / 第三方许可 | ✅ 齐全 |

`GITHUB_USERNAME` 目前出现在 5 处：`package.json` 的 `author`/`homepage`/`repository`/`bugs`，
以及 `LICENSE` 的版权行。**不要手改**，用下面的脚本一次改完。

## 1. 填账号（唯一必做的一步）

```sh
node scripts/set-release-target.mjs <你的GitHub用户名>
```

如果仓库不叫 `dsh-bilibili-live`，加 `--repo <仓库名>`。脚本只改上面那 5 处。

然后确认转绿：

```sh
node dev/selfcheck-client.mjs     # 末尾应显示「全部通过」
```

## 2. 建仓库并推上去

在 GitHub 新建一个**空**仓库（不要自动生成 README，避免首推冲突），然后：

```sh
git add -A
git commit -m "release: v1.5.1"
git remote add origin git@github.com:<你的用户名>/dsh-bilibili-live.git
git branch -M main
git push -u origin main
git tag v1.5.1 && git push --tags
```

## 3. 发布到 npm

```sh
pnpm pack            # 先本地出包看一眼内容
npm login            # 需要你自己登录，凭据不该存在仓库里
npm publish
```

发布前可再确认包名没被占：`https://registry.npmjs.org/dsh-bilibili-live` 应返回 404。
**别用 `dsh-bili-live`** —— 那个名字已被另一个 B 站插件占用。

## 4. 让用户能装到

- 用户侧：`dsh plugin add dsh-bilibili-live`，或 **插件 → 添加插件 → 包目录**装本地 checkout。
- 想让插件出现在插件市场里，还需要把这个包提交到插件目录（目录条目靠 npm 元数据生成，
  所以必须**先发布 npm**，否则目录里指向的版本是空的）。

## 5. 以后改版本

1. 改 `package.json` 的 `version`；
2. 在 `CHANGELOG.md` 顶部加一节；
3. `node dev/selfcheck-client.mjs` 确认全绿（版本号不参与断言，但发布门禁会跑）；
4. `git tag v<新版本> && git push --tags && npm publish`。

> `/ping` 的版本号每 60 秒从 `package.json` 重读，不需要另行同步。

## 维护提醒（不在仓库里的私有记录）

开发期的历史方案、逐阶段踩坑、竞品调研都在工作区根目录，**刻意没有放进仓库**：

- `../dsh-bili-live-plan.md`（工程实施方案与各阶段教训）
- `../bili-live-competitor-research.md`（竞品调研）
- `../dsh-bili-live-handoff.md`（交接说明）

它们含内部决策过程与未实现项的讨论，不属于公开发布物，也不会被 `pnpm pack` 带进包里。
