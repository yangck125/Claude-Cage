<div align="center">

<h1>Claude Cage</h1>

**Keep Miss Claude in a cage so we can better protect the time we share**

<img src="assets/claude-cage-character.png" alt="Claude Cage" width="320" />

[![Release](https://img.shields.io/github/v/release/Lee-xeo/Claude-Cage?include_prereleases)](https://github.com/Lee-xeo/Claude-Cage/releases) [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

<a href="https://trendshift.io/repositories/339051#achievements"><img src="https://trendshift.io/api/badge/trendshift/repositories/339051/daily?language=Go" alt="Trendshift — Go Repository of the Day" width="250" height="55" /></a> <a href="https://trendshift.io/repositories/339051#achievements"><img src="https://trendshift.io/api/badge/trendshift/repositories/339051/weekly?language=Go" alt="Trendshift — Go Repository of the Week" width="250" height="55" /></a>

<a href="https://trendshift.io/repositories/339051#achievements"><img src="https://trendshift.io/api/badge/trendshift/repositories/339051/daily" alt="Trendshift — Repository of the Day" width="250" height="55" /></a> <a href="https://trendshift.io/repositories/339051#achievements"><img src="https://trendshift.io/api/badge/trendshift/repositories/339051/weekly" alt="Trendshift — Repository of the Week" width="250" height="55" /></a>

**[Project website](https://claude-cage.com/) · [Download the app](https://claude-cage.com/en-US/#download) · [Plugin market](https://claude-cage.com/plugins/) · [User guide](https://claude-cage.com/docs/) · [FAQ](https://claude-cage.com/docs/troubleshooting/)**

[简体中文](README.md) · [English](README.en-US.md) · [繁體中文](README.zh-TW.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [فارسی](README.fa.md) · [한국어](README.ko.md) · [Español](README.es.md) · [မြန်မာဘာသာ](README.my.md) · [Беларуская](README.be.md) · [پښتو](README.ps.md) · [دری](README.prs.md) · [አማርኛ](README.am.md) · [Soomaali](README.so.md) · [ትግርኛ](README.ti.md) · [Français](README.fr.md)

</div>

## Design

1. **Claude itself is safe, but its harness and related programs are not** — including Claude Code, Claude Desktop, and the mail, pages, and environment signals a browser encounters.
2. **To use Claude safely, people usually choose a reverse proxy or remote control** — either pull Claude out of a remote server and run it on the host, or keep Claude in a controlled environment that operates the host remotely. We think the second approach is safer and more compliant.
3. **Cage therefore builds a lightweight local isolation environment for Claude and related programs, then uses standard MCP plugins so Claude can use this computer safely and under control** — every call that leaves the environment has a clear permission boundary and user confirmation, which is safer than exposing SSH directly.

Cage aims at three results:

- **Lock away the dangerous parts and release the useful capabilities.** Miss Claude stays in Cage, sitting on her little crab, and only reaches out to do work outside — without rebuilding a whole office inside Cage.
- **Collaborate with the open-source community through the plugin market.** The [plugin market (cage-plugins)](https://github.com/Lee-xeo/cage-plugins) treats a plugin as **MCP plus an extension**: MCP adds capabilities for Claude, and the extension customizes the Cage workbench. The community can keep contributing tools, desktop control, and workflow extensions without crowding the main repository’s issue list, while the Cage maintainers stay focused on isolation, networking, and the workbench.
- **Stay compliant, safe, lightweight, local, and inexpensive, with one-click install and setup.** There is no need to maintain bulky multi-system guests, trap Claude on an island, or take on high cloud costs and data-security risk — this can run on your own computer.

## Enough of Anthropic

As ordinary users who only want to talk and work with Claude, we are tired of juggling VPS hosts, fingerprint browsers, and environment checks, while worrying about account bans and financial loss. We propose **Claude Cage**: **a ready-to-use desktop app. Configure your own network proxy, then manage a lightweight isolation environment, time zone and language, environment checks, and plugin capabilities in one place.**

Claude Cage runs official Claude Code and Claude Desktop in a small Debian 13 environment. macOS, Windows, and Linux use the same environment. The terminal, browser, editor, official Claude Desktop, and plugin market share one workbench. Projects are shared on demand, and the network is managed separately. Plugins can call host capabilities safely, you can connect your own server, and a phone can continue work started on the computer. Key capabilities:

- Network settings isolated from the host; Cage takes over and proxies all traffic inside the environment
- Fingerprint settings isolated from the host, including time zone and language, with automatic sync to the proxy IP
- End-to-end adaptation for Claude use: browser sign-in, authorization, and the Claude Code process
- Built-in network and isolation checks that pause internet access when a critical check fails or evidence is incomplete; community and third-party checks provide extra reference

**Environment check results with Cage:**

| Network and isolation checks | Browser environment check (community reference) |
| :---: | :---: |
| <a href="assets/network-checks.png"><img src="assets/network-checks.png" alt="Network and isolation checks" width="400" /></a> | <a href="assets/community-browser-check.png"><img src="assets/community-browser-check-cropped.png" alt="Browser environment check (community reference)" width="400" /></a> |

[FuckClaude](https://fuck-claude.vercel.app/) · [LinXiaoTao / GitHub](https://github.com/LinXiaoTao/FuckClaude)

**Cage main interface:**

![Cage](www/public/workbench-2026-11.jpg)

## What you can do with it

- **Use Claude Code from a local terminal (v0.2.2).** `cage login` opens the Cage browser so you can sign in to Claude. In a project directory, `cage claude` shares the current folder and opens a session with the default account, including native Claude Code arguments and pipes. To use an account named `sarah` for this call only, run `cage sarah`. Run `cage` alone to see help. `cage start` starts the Cage service and local virtual machine in the background and returns when the environment is ready. `cage up` opens or brings back the desktop workbench. `cage update` upgrades Cage from the terminal. After the v0.2.2 npm package is published, you can also install with `npm install -g claude-cage`. [Terminal commands and examples](docs/guide/workbench.md#在本机终端使用-claude-code)
- **Work in one window.** Run Claude Code in a terminal, inspect changes in the editor, and use the Cage browser to preview services and finish sign-in.
- **Unlock more capabilities through the plugin market.** The open [plugin market (cage-plugins)](https://github.com/Lee-xeo/cage-plugins) treats a plugin as MCP plus an extension: Claude in the environment can use host capabilities such as desktop keyboard and mouse, Office documents, Blender, and command-line tools through standard MCP, and sandbox pages can customize the Cage workbench. Host plugins are protected by declared permissions and confirmation dialogs by default. [Plugins and the plugin market](docs/guide/plugins.md) · [Development spec](docs/plugins.md)
- **The same lightweight environment on three platforms.** Cage on macOS, Windows, and Linux runs the same lightweight Debian 13 environment, without maintaining complex multi-system guests. Tools and operations stay consistent. [Debian environment](docs/guide/guest-systems.md)
- **Control what is shared.** Only the default workspace and folders you open are shared. Host Claude sign-in, browser profiles, and SSH keys are not imported automatically.
- **See network status.** Built-in proxy management can import subscriptions, choose nodes, and check the exit. If a critical check fails, the environment stays offline. There is no direct fallback when the proxy is unavailable.
- **Continue later.** Tools, files, and login state stay on the virtual disk. Closing the window can leave background tasks running.
- **Manage multiple Claude Code subscriptions.** Check quotas, assign accounts to new sessions, and switch accounts to continue history after explicit authorization. [Claude Code](docs/guide/accounts.md)
- **Continue from a phone.** Pair Android or iPhone with the computer, continue Claude Code conversations and tool approvals, or operate the remote browser and Claude Desktop. [Phone connection](docs/guide/mobile.md)
- **Deploy the environment to your own server.** Deploy or connect a Linux VPS over SSH. Tools, tasks, and data stay on the server, without KVM. [Cloud deployment and SSH](docs/guide/cloud.md)
- **Connect devices over a private network.** Sign in to Tailscale inside Cage, view devices on the network, and use SSH, Web, and other TCP services. [Tailscale private network](docs/guide/tailscale.md)

Browser bookmarks, private sessions, cookies, extensions, the password safe, and appearance, resources, storage, and tool updates are covered in the [full user guide](https://claude-cage.com/docs/).

## Quick start

Send this to your agent (codex, dsh, workbuddy — probably not Claude Code 😁)

```markdown
Please install and configure Cage by following https://claude-cage.com/agent.md. First look for an installed Cage CLI in this platform’s default location, run `agent capabilities`, and check protocol and operations in the returned JSON. If no usable CLI is available, install or upgrade with an official Release package after verifying SHA256SUMS, then probe again. Ask for my consent before building from source. Import the upstream node config I exported at [file path] into Cage. If using a proxy chain, configure the relay node and then the exit node. Verify that the public exit IP is [expected IP]. Keep existing accounts, projects, and virtual-machine data. Ask me before any step that needs system authorization or before opening an issue; if something fails, tell me the cause and the suggested fix.
```

`cage agent` was introduced in the v0.1.7 series. The operations it supports are whatever `agent capabilities` returns. Building from source is only a fallback. [Agent guide](docs/guide/agent.md)

A local listen address used by Clash/Mihomo or sing-box, such as `127.0.0.1:7890`, cannot be used as an upstream node. [Migrate an existing proxy chain](docs/guide/network.md#把原客户端的代理链迁到-cage)

The only thing you need is a reliable proxy node. This project does not promote any proxy provider; you can search for one yourself.

## Download and install

Cage supports macOS, Windows, and Linux: Apple Silicon and Intel Macs on macOS 14+, Windows 10 22H2 / 11 x64, and Debian 12 / Ubuntu 22.04 / 24.04 x86_64. Ubuntu 24.04 ARM64 can build the desktop package from source by following the Linux guide. Windows ARM64 is not supported yet. [macOS](docs/getting-started.md) · [Windows](docs/windows.md) · [Linux](docs/linux.md).

1. Open the [project website](https://claude-cage.com/en-US/#download), click Download, and choose a platform.
2. On macOS, open the installer, drag **Cage** into **Applications**, then launch it from Applications. Windows: [install guide](docs/windows.md#安装并开始工作) · Linux: [install guide](docs/linux.md#安装并开始工作).
3. Follow the in-app guide to configure your own proxy, start the environment, and open a project.

The installer includes the workbench and proxy core. You do not need to install Go, Node.js, Docker, or Clash first. When creating the environment for the first time, choose a storage location; Cage downloads the Debian 13 image and development tools. Cage does not provide a proxy service or a Claude account.

The Windows installer and the first Cage launch preselect the interface language from the host display language. You can change it on the first screen. Supported languages are listed above, and you can also switch later in Settings → General → Interface language. [Interface language](docs/guide/settings.md#界面语言)

Source and installers are public. Release notes and checksums are on [GitHub Releases](https://github.com/Lee-xeo/Claude-Cage/releases). Building the workbench from source requires `uv`; platform tools are described in the [build notes](.github/CONTRIBUTING.md#工作台构建). Environment requirements, image sources, and data retention are in [Debian environment](docs/guide/guest-systems.md). Intel Mac build and verification notes are in [Intel Mac notes](docs/intel-macos-development.md).

Features depend on the build you use. The capabilities and verification scope of public installers are described in the release notes.

Signed macOS and Windows builds can update through the selected proxy. Unsigned Windows preview builds and Linux use the installer for manual updates. Save and stop tasks before updating; personal data is kept. [Upgrade and uninstall](docs/guide/maintenance.md)

## Three steps

### 1. Choose a proxy

Import a Clash/Mihomo YAML subscription or a local config, choose a node, and click Apply proxy. If you need a relay, you can configure a chained proxy. [Network and proxy](docs/guide/network.md)

### 2. Start the environment

On first start, choose a storage location, click Start Cage environment, and follow the setup guide. Progress and errors are in Operation details. Later starts reuse the same environment.

### 3. Open a project and run Claude

Click Open project, choose a folder on this computer, create a terminal, type `claude`, and finish account authorization in the Cage browser. You can also start with the default workspace without preparing a project first. Full steps are in [Getting started](docs/getting-started.md).

## Boundaries to know before use

- Edits and deletes in a shared project affect the original files on this computer, including Git operations. Use version control or backups, and check the commit result.
- Projects in the same Cage profile share one Debian environment, including its tools, accounts, and filesystem. Projects are not isolated from each other.
- Default public outbound traffic supports IPv4 TCP. DNS uses the same proxy. Public UDP, IPv6, ICMP, and direct host or LAN access are restricted. After you enable Tailscale, devices can be reached according to private-network permissions.
- Network checks show the current configuration and sampled evidence. They cannot guarantee that an account will not be restricted, and they are not a full virtualization security audit.

See [Network and data boundaries](docs/getting-started.md#网络与数据边界) for the detailed mechanism.

## Docs and contributing

The [website user guide](https://claude-cage.com/docs/) can be browsed by feature, searched, and opened at a section. See the [documentation index](docs/README.md) for each task.

| What you want to do | Start here |
|---|---|
| Have your own agent download, install, configure, and troubleshoot Cage | [Agent guide](https://claude-cage.com/docs/agent/) |
| Install for the first time, configure a proxy, and open a project | [Install and first start](https://claude-cage.com/docs/installation/) |
| Learn Debian environment requirements, space, and data retention | [Debian environment](https://claude-cage.com/docs/guest-systems/) |
| Install market plugins and manage host authorization and permission boundaries | [Plugins and the plugin market](https://claude-cage.com/docs/plugins/) |
| Develop MCP tools or custom page plugins and publish them | [Plugin development spec](docs/plugins.md) |
| Browse and submit community plugins to the open market | [cage-plugins plugin market](https://github.com/Lee-xeo/cage-plugins) |
| Add multiple subscriptions, check quotas, and assign terminals | [Multiple accounts and quotas](https://claude-cage.com/docs/accounts/) |
| Pair a phone, approve tools, and use the remote browser | [Phone connection and remote sessions](https://claude-cage.com/docs/mobile/) |
| Deploy and connect an environment on your own VPS | [Cloud deployment and SSH](https://claude-cage.com/docs/cloud/) |
| Learn each setting and when it takes effect | [Settings reference](https://claude-cage.com/docs/settings/) |
| Maintain storage, resources, updates, and backups | [Maintenance, resources, and data](https://claude-cage.com/docs/maintenance/) |
| Handle download, startup, network, and sign-in problems | [Troubleshooting](https://claude-cage.com/docs/troubleshooting/) |
| Learn file, keyboard, close, and quit behavior | [Projects, terminals, and files](https://claude-cage.com/docs/workbench/) |
| Report a reproducible problem | [GitHub Issues](https://github.com/Lee-xeo/Claude-Cage/issues) |
| Submit a fix, feature, or documentation improvement | [Contributing guide](.github/CONTRIBUTING.md) |

Want to add a new MCP capability for Claude, or build an extension page for Cage? Submit a plugin directly to [cage-plugins](https://github.com/Lee-xeo/cage-plugins), separately from the Cage main repository.

Core code and documentation contributions follow “review a `contribution` Issue → invite as a collaborator → submit a PR → review and merge”. Start with a [contribution Issue](https://github.com/Lee-xeo/Claude-Cage/issues/new?template=05-contribution.yml). After maintainers approve it and add the `accepted` label, automation sends a collaborator invitation. Accept the invitation before creating a PR. See the [contributing guide](.github/CONTRIBUTING.md) for steps and permissions.

The project is still moving quickly. Join the community groups with feedback, and community maintainers are welcome to help maintain the plugin ecosystem.

| QQ group · 273237690 | WeChat |
| :---: | :---: |
| <a href="assets/community-qq.png"><img src="assets/community-qq.png" alt="QQ group · 273237690" width="240" /></a> | <a href="www/src/assets/community-wechat.png"><img src="www/src/assets/community-wechat.png" alt="WeChat" width="240" /></a> |

[Telegram](https://t.me/claude_cage)

## Origins and license

Cage is derived from [agent-vm](https://github.com/sylvinus/agent-vm).

The main project license is [MIT](LICENSE). Bundled components keep their own licenses. Mihomo is distributed as a separate executable under GPL-3.0. See also [NOTICE](NOTICE) · [third-party licenses](THIRD_PARTY_LICENSES) · [noVNC](ui/vendor/novnc/LICENSE.txt).

Cage is an independent community project and is not affiliated with Anthropic.

## References and acknowledgements

Thanks to the following projects for core capabilities or design reference:

- [agent-vm](https://github.com/sylvinus/agent-vm): the upstream base Cage is built on.
- [Lima](https://github.com/lima-vm/lima): virtual-machine management and the Linux environment runtime.
- [gvisor-tap-vsock](https://github.com/containers/gvisor-tap-vsock): virtual-machine networking.
- [sshocker](https://github.com/lima-vm/sshocker) and [SFTP](https://github.com/pkg/sftp): file sharing between the virtual machine and the host.
- [noVNC](https://github.com/novnc/noVNC): remote display and interaction in the browser.
- [Mihomo](https://github.com/MetaCubeX/mihomo): the built-in proxy core.
- [code-server](https://github.com/coder/code-server): the browser-based code editor.
- [AIO Sandbox](https://github.com/agent-infra/sandbox): reference for the work environment and interaction design.
- [claude-switcher](https://github.com/YOURSJEYO/claude-switcher) and [Claude-Guardian](https://github.com/DUNHKpcc/Claude-Guardian): reference for network checks and security diagnostics.
- [claude-post-ban-cleanup](https://github.com/l2461090/claude-post-ban-cleanup): reference for precise inventory, protecting user data, and recoverable cache cleanup; Cage implements this independently.

<a href="https://www.star-history.com/?repos=Lee-xeo%2FClaude-Cage&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=Lee-xeo/Claude-Cage&amp;type=Date&amp;theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=Lee-xeo/Claude-Cage&amp;type=Date" />
    <img alt="Claude Cage GitHub Star History" src="https://api.star-history.com/svg?repos=Lee-xeo/Claude-Cage&amp;type=Date" width="800" />
  </picture>
</a>
