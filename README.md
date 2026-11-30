# 技能掼蛋 Demo

原生 HTML/CSS/JS 传统掼蛋可玩 Demo：约战大厅、四人牌桌、一键/自主理牌、人机与 WebSocket 联机、进贡还贡与结算（仅计分，无豆子）。

## 快速开始

### 联机 / 推荐（静态页 + WebSocket）

```bash
cd guandan-demo
npm install
npm start
```

浏览器打开：**http://127.0.0.1:3080**

- 创建房间 → 加人机（或另一浏览器加入房间号）→ 开始对局
- 端口可用环境变量 `PORT` 覆盖

### 仅静态（单机）

用任意静态服务器打开根目录，例如：

```bash
npx --yes serve -l 5173 .
```

未连上 `ws://host:3080` 时自动进入**单机模式**：创建房间 + 补满人机即可玩。

## 目录

```
index.html          # 入口
css/styles.css
js/cards.js         # 牌组
js/rules.js         # 牌型与比大小
js/arrange.js       # 一键理牌 / 自主分组
js/ai.js            # 人机
js/game.js          # 对局状态机
js/ui.js / main.js / network.js
server/server.js    # 静态资源 + WebSocket 房间
```

## 操作说明

1. **约战广场**：创建房间（随机房间号）或输入房间号加入  
2. **房间内**：加人机 / 补满 → 开始对局  
3. **对局**：点选手牌 → 出牌 / 不出；**一键理**分组标注；**自主理**将选中牌归为一组  
4. **结算**：「和当前好友重开」继续进贡流；「解散房间」回大厅  

计分器显示**我方 / 对方级数**（非豆子）。
