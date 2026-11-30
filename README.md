# 技能掼蛋 Demo

原生 HTML/CSS/JS **技能掼蛋**可玩 Demo：约战大厅、开局选技能组、四人牌桌、技能 icon/确认/广播、一键/自主理牌、人机与 WebSocket 联机。经典出牌规则不变，技能层叠加上层。

## 运行说明

### 联机 / 推荐（静态页 + WebSocket）

```bash
npm install
npm start
```

浏览器打开：**http://127.0.0.1:3080**

- 创建房间 → 加人机（或另一浏览器加入房间号）→ 开始对局 → **选技能组** → 发牌开打
- 端口可用环境变量 `PORT` 覆盖
- 服务监听 `0.0.0.0:3080`，同局域网可访问
- **局域网联机**：完整步骤见 [docs/lan-play.md](docs/lan-play.md)

### 仅静态（单机）

用任意静态服务器打开根目录；未连上 WebSocket 时自动单机：创建房间 + 补满人机即可玩。

## 技能流程

1. 开局前从 18 组技能库随机抽 **12 组**，每人 **3 组**互不重复  
2. 每人 **15 秒**选 1 组（人机自动选）；四人都选完才发牌  
3. 对局内圆形技能 icon + 剩余次数；点 icon 看描述；主动技确认面板；被动自动/可取消确认  
4. 广播：`[名] 使用【技】获得/失去 …`  
5. **快冲补给**：三带二时若手中有对子，随机将该对**生成同点牌补成三张**；无对子不触发  
6. 印点（「点」角标）为本局资源，结算清空  

优先可玩：G01–G08、G10–G13 及变体 G09、G14–G18（共 18 组）。

## 目录

```
index.html
css/styles.css
js/cards.js / rules.js / arrange.js / ai.js / game.js
js/skills/catalog.js   # 18 组技能库
js/skills/engine.js    # 选组 / 触发 / 效果
js/ui.js / main.js / network.js
server/server.js
scripts/skill-smoke.mjs
```

## 测试

```bash
npm run test:ai
npm run test:skills
```
