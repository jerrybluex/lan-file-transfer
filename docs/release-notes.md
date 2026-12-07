## 功能
- Windows / macOS 局域网文件互传，接收端每次弹窗确认
- 自动发现局域网设备（mDNS 绑定真实网卡，支持刷新重扫与保活探测）
- 多文件累加队列、单项移除、收发双向进度
- 中文文件名不乱码，默认保存到系统下载目录

## 下载
- Windows 10/11 x64：`LAN.File.Transfer-0.1.0-Windows-x64.exe`
- macOS Apple 芯片（M 系列）：`LAN.File.Transfer-0.1.0-macOS-arm64.dmg`
- macOS Intel：`LAN.File.Transfer-0.1.0-macOS-x64.dmg`

## macOS 首次打开
安装包未做 Apple 签名与公证：右键应用 ->「打开」；若提示「已损坏」，在终端执行：

```bash
xattr -dr com.apple.quarantine "/Applications/LAN File Transfer.app"
```
