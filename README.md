# GENZCLOUD for Visual Studio Code

**Build. Deploy. Ship.** | Developer Beta | v0.1.0

Manage your GENZCLOUD projects and supported deployments in a familiar editor. GENZCLOUD is built in Cambodia.

[Website](https://genzcloud.site/) · [Docs](https://docs.genzcloud.site/) · [Official CLI](https://github.com/genzcloud-dev/genzcloud-cli) · [System status](https://genzcloud.site/status)

## Install

- Visual Studio Code 1.95 or newer.
- Node.js 22.12 or newer (Node.js 24 recommended).
- Official GENZCLOUD CLI v0.2.1 or newer.

Install the public CLI source archive using the instructions at [CLI installation](https://docs.genzcloud.site/cli/install/index.html):

```sh
npm install -g https://github.com/genzcloud-dev/genzcloud-cli/archive/refs/heads/main.tar.gz
genzcloud --version
```

Install the provided **VSIX** only when you choose to: open Extensions, choose the menu, then **Install from VSIX...**, and select the downloaded GENZCLOUD VSIX. This repository is not a Visual Studio Marketplace listing.

Open the GENZCLOUD Activity Bar icon in a trusted local workspace. The extension performs no network requests on activation. It is a local desktop extension, not a browser-only VS Code extension; remote ZIP paths are unsupported.

## Commands

Open the Command Palette and search for **GENZCLOUD**.

| Command | What it does |
| --- | --- |
| Sign In | Opens the installed CLI's official device authorization flow in a local terminal. Approve your own code, then run Refresh Projects. |
| Refresh Projects | Lists projects available to the current CLI session. |
| Load Deployments | Selects a project and loads its deployments. |
| Deployment Status | Selects a deployment and shows current details. |
| Show Deployment Logs | Displays build logs locally in the GENZCLOUD Output channel. |
| Deploy ZIP | Reloads authorized projects, selects one project and a local ZIP file, then asks for explicit confirmation before uploading. |
| Check Platform Health | Requests platform health without authenticating. |
| Open Documentation | Opens GENZCLOUD developer docs. |
| CLI Installation Guide | Opens instructions for Windows, Kali Linux/Debian/Ubuntu and macOS. |

From the project tree, the refresh, sign-in and upload icons are available in the view toolbar. Expand a project, then click **Load Deployments** or use the inline actions for status and logs. There is no automatic polling or automatic deployment.

## Sign-in and security

The extension invokes the installed official CLI directly as a local Node.js process, without shell interpolation. It does not read, store, display, or extract session tokens, passwords, browser cookies, or CLI configuration files. Authentication and token expiration are handled by the CLI. The extension is pinned to the official HTTPS API origin; local or custom API URLs are intentionally unsupported. Do not approve unknown authorization codes. Sign-in requires your direct browser consent.

The extension uses machine-level settings only. It will not execute Node or CLI code from a workspace. The project picker uses the current authorized projects; deploy requires deliberate local ZIP selection and a modal confirmation identifying the project ID, file and size. The CLI checks upload limits and the server still enforces all permissions, approvals, rate limits and safety checks. No automatic retries are made. A timeout does not cancel a deployment; check status before re-submitting.

Build logs may contain sensitive project output. They stay in the user's local editor Output channel, but should not be pasted publicly. Do not put secrets into deploy archives. General backend runtimes and payments remain disabled in Developer Beta.

## CLI resolution

Install Node and the CLI globally. The extension looks for Node on absolute PATH entries and for the official npm CLI package's cli.mjs in standard global installation paths. It verifies the package name, entry point, and version. It excludes current workspace paths, including symlink targets, and never executes a Windows npm batch shim. If your global npm prefix is custom, use these User (machine) settings:

```json
{
  "genzcloud.nodePath": "C:/Program Files/nodejs/node.exe",
  "genzcloud.cliPath": "C:/Users/username/AppData/Roaming/npm/node_modules/@genzcloud-dev/cli/cli.mjs"
}
```

On Linux or macOS, use equivalent absolute paths pointing to the installed Node executable and official CLI package. The extension intentionally ignores workspace overrides; never point these machine settings at arbitrary scripts.

## Local development

```sh
npm run check
npm test
```

The tests use mock VS Code APIs and fake subprocess streams; no live network requests, credentials, or deploys occur. To build the VSIX locally using the official Visual Studio Code extension packaging tool, install @vscode/vsce from npm and run:

```sh
npm run package
```

This project has no runtime dependencies beyond Node/VS Code and the separately installed official GENZCLOUD CLI. Marketplace publishing is not part of this source release. No open-source license grant is implied by publication.
