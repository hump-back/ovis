/**
 * Korean for the settings keys of Settings → Phone & devices → Access: the rest of the settings part
 * (./settings.ko.ts), kept apart so each file stays short. Both files are the one settings part,
 * so a key lives in only one of them; its header lists the settings files and the register.
 */
export const SETTINGS_ACCESS_KO: Record<string, string> = {
"phone browser PC pair pairing code QR relay Tailscale Wi-Fi address add PC remote PCs": "폰 브라우저 PC 페어링 코드 QR 릴레이 Tailscale Wi-Fi 주소 PC 추가 원격 PC",
  "Devices and access": "기기와 접속",
  "Named agent groups": "에이전트 그룹 직접 만들기",
  "Agents under workspaces": "워크스페이스 아래에 에이전트",
  "List switch atop the sidebar": "사이드바 위 목록 전환",
  "Hide the Agents list": "에이전트 목록 숨기기",
  "Sign out of this PC": "이 PC에서 로그아웃",
  "This app": "이 앱",
  "Use the relay": "릴레이 사용",
  "Relay data": "릴레이 데이터",
  "What each PC sent and received through the Ovis relay. A direct connection on the same Wi-Fi or over Tailscale is not counted.": "각 PC가 Ovis 릴레이로 보내고 받은 데이터입니다. 같은 Wi-Fi나 Tailscale로 직접 연결한 것은 세지 않습니다.",
  "Sent|relay data": "보냄",
  "Received|relay data": "받음",
  "Since Ovis started {duration} ago": "Ovis 시작 후 {duration} 동안",
  "Today|relay data": "오늘",
  "Last 7 days|relay data": "최근 7일",
  "Tablet": "태블릿",
  "machines computers plugins phone pair relay QR code Remote PCs": "기기 컴퓨터 플러그인 폰 페어링 릴레이 QR 코드 원격 PC",
  "Connected to this PC": "이 PC에 연결된 기기",
  "Remote action log": "원격 작업 기록",
  "What other devices, PCs and MCP or SDK clients do on this PC is written to a file on it that only you can read, and is never sent anywhere. Typed text, messages and file contents are left out, and so is what you do at this PC's own screen.": "다른 기기, PC, MCP·SDK 클라이언트가 이 PC에서 한 작업을 이 PC의 파일에 기록합니다. 이 파일은 나만 읽을 수 있고 어디로도 보내지 않습니다. 입력한 글, 메시지, 파일 내용은 기록하지 않으며, 이 PC 화면에서 직접 한 작업도 기록하지 않습니다.",
  "Run ovis audit on that PC to see it.": "보려면 그 PC에서 ovis audit를 실행하세요.",
  "Always on": "항상 켜짐",
  "audit security log history": "감사 보안 기록 로그 내역",
  "Its last write failed ({code}), so actions are not being logged.": "마지막 기록에 실패해서({code}) 작업이 기록되지 않고 있습니다.",
  "Not writing": "기록 안 됨",
};
