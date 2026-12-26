/**
 * Simplified Chinese for the settings keys of Settings → Phone & devices → Access: the rest of the settings part
 * (./settings.zh.ts), kept apart so each file stays short. Both files are the one settings part,
 * so a key lives in only one of them; its header lists the settings files and the register.
 */
export const SETTINGS_ACCESS_ZH: Record<string, string> = {
"phone browser PC pair pairing code QR relay Tailscale Wi-Fi address add PC remote PCs": "手机 浏览器 PC 配对 配对码 QR 中继 Tailscale Wi-Fi 地址 添加 PC 远程 PC",
  "Devices and access": "设备与访问",
  "Named agent groups": "自命名代理分组",
  "Agents under workspaces": "在工作区下显示代理",
  "List switch atop the sidebar": "侧边栏顶部的列表切换",
  "Hide the Agents list": "隐藏 Agent 列表",
  "Sign out of this PC": "从此 PC 退出登录",
  "This app": "此应用",
  "Use the relay": "使用中继",
  "Relay data": "中继流量",
  "What each PC sent and received through the Ovis relay. A direct connection on the same Wi-Fi or over Tailscale is not counted.": "每台 PC 通过 Ovis 中继发送和接收的流量。同一 Wi-Fi 或 Tailscale 上的直连不计入。",
  "Sent|relay data": "发送",
  "Received|relay data": "接收",
  "Since Ovis started {duration} ago": "Ovis 启动后的 {duration}",
  "Today|relay data": "今天",
  "Last 7 days|relay data": "最近 7 天",
  "Tablet": "平板",
  "machines computers plugins phone pair relay QR code Remote PCs": "机器 电脑 插件 手机 配对 中继 QR 代码 远程 PC",
  "Connected to this PC": "已连接到此电脑的设备",
  "Remote action log": "远程操作记录",
  "What other devices, PCs and MCP or SDK clients do on this PC is written to a file on it that only you can read, and is never sent anywhere. Typed text, messages and file contents are left out, and so is what you do at this PC's own screen.": "其他设备、PC 以及 MCP 或 SDK 客户端在这台 PC 上的操作会写入这台 PC 上只有你能读取的文件，不会发送到任何地方。不记录输入的文字、消息和文件内容，也不记录你在这台 PC 屏幕上的操作。",
  "Run ovis audit on that PC to see it.": "要查看，请在那台 PC 上运行 ovis audit。",
  "Always on": "始终开启",
  "audit security log history": "审计 安全 日志 记录 历史",
  "Its last write failed ({code}), so actions are not being logged.": "上次写入失败（{code}），操作没有被记录。",
  "Not writing": "未在写入",
};
