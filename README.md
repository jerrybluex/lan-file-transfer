# LAN File Transfer

LAN File Transfer 是一个用于 Windows 和 macOS 的局域网文件互传桌面工具。两台电脑在同一个局域网内打开应用后，可以互相发送文件；接收方每次都会弹窗确认，确认后才开始传输。

## 下载安装

| 平台 | 安装包 | 安装方式 |
| --- | --- | --- |
| Windows 10 / 11（x64） | [LAN File Transfer-0.1.0-Windows-x64.exe](https://github.com/jerrybluex/lan-file-transfer/releases/latest/download/LAN%20File%20Transfer-0.1.0-Windows-x64.exe) | 双击安装 |
| macOS（Apple 芯片：M1 / M2 / M3 / M4…） | [LAN File Transfer-0.1.0-macOS-arm64.dmg](https://github.com/jerrybluex/lan-file-transfer/releases/latest/download/LAN%20File%20Transfer-0.1.0-macOS-arm64.dmg) | 打开 dmg，把应用拖到「应用程序」 |
| macOS（Intel 芯片） | [LAN File Transfer-0.1.0-macOS-x64.dmg](https://github.com/jerrybluex/lan-file-transfer/releases/latest/download/LAN%20File%20Transfer-0.1.0-macOS-x64.dmg) | 同上 |

所有版本与历史安装包见 **[Releases 下载页](https://github.com/jerrybluex/lan-file-transfer/releases/latest)**。

macOS 安装包未做 Apple 签名与公证，首次打开如果被系统拦截：

1. 右键（或 Control + 点击）应用 →「打开」→ 再点「打开」；
2. 若提示「已损坏，无法打开」，在终端执行下面命令后再打开：

```bash
xattr -dr com.apple.quarantine "/Applications/LAN File Transfer.app"
```

## 主要功能

- Windows 和 macOS 双向传文件
- 自动发现同一局域网内的设备，并定期探测保活（设备不会几分钟后凭空消失）
- 支持手动输入 `IP:端口` 连接
- 手动连接成功后，双方都会出现在对方设备列表里
- 支持拖入文件或手动选择文件，多次选择累加进队列，可单项移除
- 接收端每次弹窗确认，避免被动接收陌生文件
- 发送端和接收端都显示传输进度和操作日志
- 中文文件名双向传输不乱码
- 接收文件默认保存到系统下载目录
- 支持打包成 Windows 安装器和 macOS 安装包

## 使用方式

### 方式一：使用安装包

Windows 用户可以安装 `dist/` 目录里生成的 `.exe` 安装器。

macOS 用户可以安装在 Mac 上生成的 `.dmg` 文件。

安装后不需要安装 Node.js，也不需要执行 `npm install`。

### 方式二：从源码运行

需要先安装 Node.js。

```bash
npm install
npm start
```

## 双向连接说明

应用默认优先监听 `47821` 端口。每台电脑左侧都会显示自己的连接地址，例如：

```text
192.168.1.103:47821
```

如果自动发现失败，可以在另一台电脑的“手动连接”输入框里填写这个地址。

例如：

- Mac 连接 Windows：在 Mac 里输入 Windows 显示的 `IP:端口`
- Windows 连接 Mac：在 Windows 里输入 Mac 显示的 `IP:端口`

手动连接成功后，双方都会自动登记到对方设备列表里，之后两边都可以互相发送文件。

## 打包安装文件

### Windows

在 Windows 上运行：

```powershell
npm install
npm run dist:win
```

生成的安装器在：

```text
dist/
```

### macOS

macOS 安装包建议在 Mac 上生成：

```bash
npm install
npm run dist:mac
```

生成的 `.dmg` 和 `.zip` 在：

```text
dist/
```

## 开发命令

```bash
npm start
npm run check
npm test
npm run test:slow
npm run dist:win
npm run dist:mac
```

`npm test` 在不启动 Electron 的情况下跑协议与设备发现回归；`npm run test:slow` 是一条约 150 秒的设备保活用例。

## 故障排查

### 看不到设备

先点设备栏的刷新按钮，它会重新发起一次局域网扫描并探测已知设备。仍然看不到时，使用手动连接，填写对方应用左侧显示的 `IP:端口`。

设备出现在列表里但发送失败，通常是防火墙拦住了 TCP 端口，见下一节。

### Windows 无法被连接

Windows 如果处于公共网络，或者防火墙阻止入站连接，需要允许 TCP `47821` 端口：

```powershell
New-NetFirewallRule -DisplayName "LAN File Transfer TCP 47821" -Direction Inbound -Protocol TCP -LocalPort 47821 -Action Allow -Profile Any
```

如果要尝试自动发现，也可以允许 mDNS：

```powershell
New-NetFirewallRule -DisplayName "LAN File Transfer mDNS UDP 5353" -Direction Inbound -Protocol UDP -LocalPort 5353 -Action Allow -Profile Any
```

### macOS 无法被连接

检查 macOS 防火墙是否允许本应用接收传入连接。首次启动时，如果系统弹出网络权限或防火墙提示，请选择允许。

### 校园网或公司网无法互传

有些 Wi-Fi 会开启客户端隔离，即同一个 Wi-Fi 下的设备不能互相访问。这种情况下应用本身正常，但局域网互传会被网络策略阻止。

## 技术栈

- Electron
- Node.js HTTP server
- Bonjour / mDNS 局域网发现
- Busboy multipart 文件接收
- electron-builder 桌面安装包打包

## License

MIT
