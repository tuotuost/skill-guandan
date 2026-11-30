# 本机局域网联机

## 你（房主）电脑

```bash
git clone https://github.com/tuotuost/skill-guandan.git
cd skill-guandan
npm install
npm start
```

浏览器打开：`http://127.0.0.1:3080`

查本机局域网 IP（示例）：

- macOS / Linux：`ipconfig getifaddr en0` 或 `hostname -I`
- Windows：`ipconfig`，看「无线局域网」里的 IPv4

把下面链接发给同 Wi‑Fi 的小伙伴：

`http://你的局域网IP:3080`

例如：`http://192.168.1.23:3080`

## 防火墙

若别人打不开：在系统防火墙放行 **入站 TCP 3080**，并确认手机/电脑连的是**同一 Wi‑Fi**（访客网络常隔离设备）。

## 联机玩法

1. 你创建房间，记下房间号。  
2. 对方打开同一链接，输入房间号加入。  
3. 空位可加人机，满 4 人开局。

关终端即停服；下次再 `npm start`。
