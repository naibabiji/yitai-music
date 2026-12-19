# 一台音乐 · Yitai Music

<img src="public/icon-192.png" alt="一台音乐" width="88" height="88">

把自己的音乐放在 VPS 上，在电脑和手机浏览器打开同一个网址即可播放。一台音乐使用 Navidrome 管理曲库，提供独立网页播放器、Go 网关和 Docker Compose 安装工具。可以独立运行，也可以接入已有的反向代理或 WP Panel。

**一台音乐 v1.0.0** · [查看发行包](https://github.com/naibabiji/yitai-music/releases)。Linux x86_64 服务器可用 root 在 SSH 终端执行以下命令。请先确认信任[安装脚本](scripts/install.sh)。

```bash
curl -q -fsSL --proto '=https' https://raw.githubusercontent.com/naibabiji/yitai-music/main/scripts/install.sh | bash
```

已有面板请选择 1，保存管理员登录信息，按提示配置域名反代。日常管理输入 `ytmusic`。支持的系统、sudo 用法、离线安装和维护步骤见[中文指南](docs/本机运行.md)。

## 两种听歌方式

- **我的曲库**默认启用。支持搜索、收藏、歌单、同步歌词、队列和浏览器缓存。管理员可以上传歌曲、管理文件和查看曲库所在硬盘的空间。
- **在线音乐**单独开关，新装默认关闭。管理员可配置共享音源，普通用户获得授权后也可添加个人音源。支持综合搜索、混合队列和自动换源。管理员可将有权留存的音频和歌词保存到私人曲库。关闭在线功能后，曲库仍可独立使用。

项目不附带第三方音源脚本、音源下载地址或音乐文件。只导入可信、获授权的内容。在线综合搜索会把关键词发送给本站和外部目录服务。只查本站时请选择「私人曲库」。浏览器缓存按账号和模式分别管理，清理缓存不会删除服务器歌曲。

## 从源码构建

在 Linux 上准备 Node.js、npm、Go 和 Bash。验证环境使用 Node.js 22.22、npm 11、Go 1.26.12 和 Linux amd64。部署机器还需要 Docker、Compose v2 和[安装指南](docs/本机运行.md)列出的系统工具。

```bash
git clone https://github.com/naibabiji/yitai-music.git
cd yitai-music
npm ci
npm test
go test ./...
go vet ./...
bash scripts/package.sh
```

构建结果在 `artifacts/`，包括压缩包、支持架构的一键安装器和 SHA-256 校验文件。安装前确认来源并核对校验值。首次试用可按安装指南选择仅本机访问。已有曲库请先备份，建议先在独立目录用少量样本验证。

在已有 Chrome 的开发机上，可用模拟音源运行以下测试。无需提供真实账号或音源密钥。

```bash
node tests/source-import.mjs
node tests/online.mjs
```

## 使用限制

- 浏览器播放、缓存、后台运行和锁屏切歌受设备、系统及媒体站策略影响。第三方音源的可用性和音质可能变化。
- 服务器磁盘用量与浏览器缓存用量分别统计。服务器备份含账号和配置数据，请妥善保管。
- 请勿在公开问题中粘贴账号凭据、原始日志、带签名的播放链接或个人曲库。第三方依赖及镜像遵循各自的许可，构建产物附有组件声明。

## 开源许可

一台音乐采用 [GNU AGPL 第 3 版](LICENSE)（AGPL-3.0-only），允许使用、修改和商用。分发修改版时，须按同一许可授权并按协议提供对应源码。如果修改后通过网络提供服务，还须在显著位置向所有通过网络与该版本交互的用户提供免费获取该版本对应源码的方式。

第三方组件遵循各自的许可。本项目的许可不授予音乐、歌词、封面或第三方音源脚本的使用权。
