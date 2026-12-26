# AGENTS.md — 车账本 (car-cost) 项目说明书

## 1. 项目概览

- **项目名称**：车账本（`car-cost`）
- **定位**：个人交通费与油耗记录 PWA（支持加油、高速费、保养维修、保险、停车、洗车、其他支出、顺风车收入），数据仅存本机 IndexedDB，支持离线使用与 iPhone 添加到主屏幕。
- **技术栈**：原生 HTML5 + CSS3 + ES Modules JavaScript（零框架、零构建），IndexedDB + Service Worker，JSON 备份恢复与 CSV 导出。
- **环境**：Windows 本地开发（Python 3.14 静态预览服务），GitHub 远端 `https://github.com/WSnAu/car-cost.git`，GitHub Pages 静态托管（默认约定 `https://wsnau.github.io/car-cost/`，如实际域名不同请同步更新）。

## 2. 目录结构与命名约定

```
car-cost/
├── index.html          # 单页结构与视图容器
├── manifest.json       # PWA 主屏幕配置
├── sw.js               # Service Worker 离线缓存
├── css/style.css       # 极简黑白高对比度样式（支持深色模式）
├── js/
│   ├── app.js          # 界面状态、表单、导航、弹窗与交互逻辑
│   ├── db.js           # IndexedDB 封装（records / meta）
│   ├── fuel.js         # 油耗计算（加满法 & 累计估算法）
│   ├── stats.js        # 年度统计、里程统计与 SVG 柱状图
│   ├── backup.js       # JSON 备份恢复与 CSV 导出
│   └── types.js        # 费用类型定义与图标
├── icons/              # PWA 图标（180 / 192 / 512）
├── .stitch/            # 设计稿与设计规范（DESIGN.md）
├── README.md           # 使用与发布说明
├── AGENTS.md           # 项目说明书
└── MEMORY.md           # 项目经验本
```

- 临时脚本、排查中间产物统一放入 `_sandbox/`（不要提交到仓库）。
- 禁止使用 `new`、`final`、`v2`、`copy` 等后缀命名文件。

## 3. 常用验证命令

- **本地预览服务**：
  ```powershell
  py -m http.server 8765 --bind 127.0.0.1 --directory D:\AI_Google\car-cost
  ```
- **发布版本检查**：每次修改静态资源后，同步递增 `sw.js` 中的 `CACHE` 版本号与 `index.html` 关于面板版本号。
- **回归核验**：在真实浏览器（Chrome）打开预览地址，确认 Console 零报错、零未捕获异常，覆盖「新建 / 编辑保存 / 编辑删除 / 返回放弃 / 浏览器后退 / 草稿恢复 / 三算一与校验 / 油耗与统计 / 备份导入导出」关键路径。

## 4. 边界分级

- **✅ Always（直接做）**：
  - 修改代码后同步检查 `sw.js` 缓存版本与 `index.html` 版本号并执行对应验证。
  - 进入会话先完整读取 `AGENTS.md` 和 `MEMORY.md`，结束前主动回写重要经验或决策。
- **⚠️ Ask First（先确认）**：
  - 超过 3 个文件的架构重构或目录结构调整。
  - 修改 IndexedDB schema 版本或数据结构迁移。
  - 变更现有核心交互习惯或视觉风格（参考 `.stitch/DESIGN.md`）。
- **🚫 Never（禁止）**：
  - 密钥、token、密码写入代码或文档。
  - 注释掉报错以掩盖问题（必须找根因）。
  - 未经用户指令自动执行 `git push`。
  - 删除 `AGENTS.md` 或 `MEMORY.md`。

## 5. 工作流程

1. 每次干活前先完整阅读 `AGENTS.md` 与 `MEMORY.md`。
2. 遇到稳定架构决策、踩坑经验、用户明确纠正或重要资源变化，主动局部更新 `MEMORY.md` 并标注日期。
3. 每次交付结束前，用一句话回显「本次新增或更新的记忆：...」。
