# MEMORY.md — 车账本 (car-cost) 项目经验本

> 严格控制在 200 行内，只记稳定状态、关键决策与踩坑经验，不写流水账。

## Snapshot（当前状态）

- **更新日期**：2027-01-02
- **当前版本**：关于页 `v3.0` / Service Worker 缓存 `car-cost-v14`
- **当前进展**：已与 GitHub `origin/main`（`7728a97`）核对对齐，按用户确认的「现代出行美学全面焕新 + 全部三组顺手度增强」完成全站 v3.0 UI 重构与功能落地，通过跨文件静态核验（HTML/DOM/CSS 双主题/ESM/SW 缓存）并推送至 `origin/main`（本机 Chrome 未开启远程调试，实机视觉回归待用户线上/本地体验反馈）。

## 项目速览

- 纯前端零构建 PWA（原生 HTML/CSS/ESM JS + IndexedDB + Service Worker）。
- 无 `node` 命令行环境，本机具备 Python 3.14（需在沙箱外调用），静态预览与 Chrome 浏览器动态 `import()` 可直接做端到端和模块级断言验证。
- 数据仅存浏览器本地 IndexedDB（数据库名 `car-cost`，stores：`records`、`meta`）。

## 架构决策（Decision Log）

| 日期 | 决策 | 原因 | 为何未选替代方案 |
|---|---|---|---|
| 2027-01-02 | 视觉升级为现代出行美学（v3.0）：浅灰画布 + 阴影白卡 + 轻磨砂顶底栏 + 八大分类低饱和语义色 + 反白统计主仪表卡 | 原纯黑白线框风层级偏平、长列表无法凭色一眼区分费用类型、图表信息感不足 | 纯黑白微调无法解决分类扫读效率与视觉层次的天花板 |
| 2027-01-02 | 主题三态（`auto`/`light`/`dark`）存 `localStorage.carCostTheme`，在 `<head>` 内联同步 `data-theme` 与单一 `#themeColorMeta` | 彻底消除深色模式刷新白屏闪烁，并让手动锁主题时 iOS 状态栏颜色同步匹配 | 仅靠双份 `media` meta 标签在手动覆写系统主题时状态栏会错色 |
| 2027-01-02 | 分类语义色统一由 CSS `[data-cat]` 变量承载，`svg` 与进度条直接消费 `var(--cat)` | 切换浅/深色主题时图标、徽章、进度条与油耗趋势面积渐变实时无重绘同步 | JS 内硬编码色值在切主题时需要全量重绘 DOM |
| 2027-01-02 | `startEdit(id, returnView)` 记录来源视图（`list`/`stats`）并由 `backToList` 托管返回 | 统计页新增「点击加满区间行直达编辑」，保存或返回应无缝回到统计页原滚动位置 | 固定返回明细页会打断用户在统计页复盘油耗的动线 |
| 2026-12-26 | 编辑退出统一使用 `pendingLeave` 托管 `history.back()` 与 `popstate` | 程序主动调 `history.back()` 时异步触发 `popstate`，若未区分主动退出与用户返回，会误判未保存并丢失 `savedId` | 若直接清空 `editing` 再调 `history.back()`，仍需防止竞态与底栏跳转残留 `editId` |
| 2026-12-26 | IndexedDB 监听 `db.onclose` 并在 `InvalidStateError` 时自动重连一次 | iOS Safari 主屏 PWA 切后台后常回收空闲 IDB 连接，不重连会导致后续操作永久失败 | 每次操作都重新 `indexedDB.open` 开销不必要且增加并发风险 |
| 2026-12-26 | 全局 `pointerdown` 失焦逻辑排除 `button, a` | 手机端键盘弹起时点「保存」若在 `pointerdown` 提前 `blur()`，布局瞬间塌陷导致首击丢失 | 改为在 `show()` 和 `saveRecord()` 内主动收键盘，既保留收起体验又保证首击命中 |
| 2026-12-26 | 油耗/里程/CSV 同日排序统一为 `date -> odometer -> createdAt` | 补录同一天较早里程的记录时，仅靠 `createdAt` 排序会误判里程回退而断链 | 仅按 `date` 排序在同日多笔时顺序不确定 |
| 2026-12-26 | 保持零构建纯 ESM 架构 | 仓库直接托管于 GitHub Pages，零依赖易维护 | 引入构建链会增加个人工具的维护与发布成本 |

## 踩过的坑 / 纠正（Feedback）

- **2027-01-02**：主金额盒内新增清空按钮 `#amountClear` 时，外层不可继续用 `<label>`（按钮嵌套在 `<label>` 内非法且易误触焦），需改为 `<div>` 并补充点击空白区域聚焦 `F.amount` 的代理监听。
- **2027-01-02**：8 宫格中「顺风车」不再通过单独增加 `padding-top` 避让角标，否则图标基线会比其余 7 格偏低；改用紧凑 `收` 角标放右上角保持 8 格基线完全齐平。
- **2026-12-26**：`backToList()` 若在 `history.state.editId` 存在时只调 `history.back()` 并提前 `return`，会引发连锁 Bug（保存/删除误弹放弃框、点返回弹两次、保存后高亮丢失）。
- **2026-12-26**：`saveRecord()` 的 `finally` 块不能用编辑前缓存的 `prevBtnText` 回写按钮文案，否则退出编辑后「记一笔」主按钮会残留成「保存修改」。
- **2026-12-26**：`initApp()` 原先调用 `resetForm()`（内部清空 `DRAFT_KEY`）紧接着再 `restoreDraft()`，导致刷新页面草稿恢复实际失效；需通过 `resetForm({ keepDraft: true })` 统一处理。
- **2026-12-26**：`confirmSheet` 重入时必须先卸载上一轮全部 5 个事件监听器（`closeActiveSheet`），否则新旧回调会串台。
- **2026-12-26**：新建记录 Toast「撤销」仅应在 `!editing && !hasUnsavedInput()` 时回填草稿，避免覆盖用户正在编辑的另一条记录。
- **2026-12-26**：Windows 本机无 `node`，验证 ES 模块时用 `py -m http.server` + Chrome 浏览器内动态 `import()`；服务需在沙箱外启动供浏览器访问，验完立即关闭。

## 外部资源入口

- Git 远端：`https://github.com/WSnAu/car-cost.git`（分支 `main`）
- 线上静态页默认约定：`https://wsnau.github.io/car-cost/`（如实际域名不同待用户确认）
- 设计规范：`.stitch/DESIGN.md`

## 用户偏好速查

- 默认中文沟通，代码/命令/变量名英文；结论先行，决策讲清「为什么」与「对用户的影响」。
- 不要谄媚；发现问题直说。
- 改完主动跑真实验证，不注释报错。
- 绝不自动执行 `git push`，等用户指令。
- 结束交付前用一句话回显「本次新增或更新的记忆」。
