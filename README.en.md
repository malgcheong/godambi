<div align="center">

<img src="assets/logo.svg" width="112" alt="GoDambi logo">

# GoDambi

**Gather your AI coding agents in one gym. Watch them work and hand out tasks from a single screen.**

[![Release](https://img.shields.io/github/v/release/malgcheong/godambi?color=f5c400&label=release)](https://github.com/malgcheong/godambi/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-2b2b2b)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20iPhone-2b2b2b)
![Rust](https://img.shields.io/badge/Rust-1.85%2B-b7410e?logo=rust&logoColor=white)

[Website](https://godambi.dev) · [Install](#-quick-start) · [Guide (Korean)](docs/guide.md) · [한국어](README.md)

<img src="assets/readme/s-route.jpg" alt="Sessions working in the gym, with a chat panel" width="860">

</div>

> The app UI and the detailed guide are in Korean for now.

## ✨ What it does

GoDambi runs several Claude Code sessions (and optionally Codex CLI) as "members". They work and rest in a 3D gym, and you pick one to chat with on the right.

- 🏊 **See everyone at a glance**: who is working, who is resting, and which tool each one is using.
- 📮 **One task box**: type a task at the bottom and it goes to the right session, or a new one is created.
- 🤝 **Agents delegate to each other**: `dambi assign` hands work to another member and brings the result back. Repo tasks get their own git worktree.
- 🧠 **Memory and manuals**: memories build up per topic, and repeated jobs become manuals the next session follows.
- ♻️ **Conversations that don't break**: when the context fills up, the session writes a handoff and is swapped for a fresh one. The chat just continues.
- 📱 **Approve from your iPhone**: shell-command approvals arrive as notifications, so you can allow or deny them on the go.

## 🚀 Quick start

**macOS app**: download the `.dmg` from [Releases](https://github.com/malgcheong/godambi/releases/latest) and drag it into Applications. It is notarized by Apple.

**macOS · Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/malgcheong/godambi/main/install.sh | bash
```

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/malgcheong/godambi/main/install.ps1 | iex
```

It opens `http://127.0.0.1:47610/` in your browser (or the app window). Check that Claude Code shows as connected under Settings → AI, then type your first task.

> **Requirements**: a logged-in [Claude Code](https://docs.anthropic.com/en/docs/claude-code) 2.1.280+. Codex CLI is optional.
> Building from source needs Rust 1.85+ and Node 22.

> [!WARNING]
> Every member is a real CLI process that runs shell commands and edits files in its working folder.
> Shell commands need your approval in the UI by default. Turn on auto-approve (`session_approval = "auto"`) only for folders you trust.
> Members use your subscription quota (or API credits) as they work.

## 🛠️ Development

```sh
git clone https://github.com/malgcheong/godambi.git && cd godambi
./run.sh --build                                  # build and start (about 10 minutes the first time)
cargo test -p nh-proto -p nh-daemon -p nh-cli     # same tests as CI
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for commit rules.

## ✍️ Code signing policy

Windows releases are being prepared for signing through the SignPath Foundation's free program for open source projects.
Once approved: Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- Only binaries built by this repository's GitHub Actions ([release.yml](.github/workflows/release.yml)) from the tagged source are signed.
- Committers and reviewers: [malgcheong](https://github.com/malgcheong)
- Approvers (each signing request): [malgcheong](https://github.com/malgcheong)
- Privacy: this program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.
  The daemon listens on 127.0.0.1 only. The agent CLIs you choose to run (Claude Code, Codex) talk to their own providers under their own terms,
  and the optional iPhone push relay is used only when you pair a phone. See the [privacy policy](https://godambi.dev/privacy).

## 📄 License

The code is [MIT](LICENSE). The names "GoDambi" and "고담비", the logo and app icons, and the character models are not covered by MIT.
If you publish a fork, please use a different name and icon. See [TRADEMARKS.md](TRADEMARKS.md) and [ASSETS-LICENSE.md](ASSETS-LICENSE.md).
