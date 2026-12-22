<p align="center"><img src="src/renderer/assets/icon.png" width="88" alt="TaxDownload icon"></p>

# TaxDownload

**A Windows download manager with segmented transfers and browser integration.**

Queue HTTP and HTTPS downloads, pause and resume transfers, and hand off files from Firefox, Chrome, or Edge. TaxDownload is built with Electron and Node.js.

[![Latest release](https://img.shields.io/github/v/release/Taxperia/taxdownload?style=flat-square)](https://github.com/Taxperia/taxdownload/releases/latest)
[![Windows x64](https://img.shields.io/badge/platform-Windows%20x64-0078D4?style=flat-square)](#install)
[![License MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

[Download for Windows](https://github.com/Taxperia/taxdownload/releases/latest) · [Browser setup](#browser-integration) · [Report a bug](https://github.com/Taxperia/taxdownload/issues/new?template=bug_report.yml) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Install

Get the Windows x64 installer from [GitHub Releases](https://github.com/Taxperia/taxdownload/releases/latest). Choose the Firefox XPI or the Chrome and Edge ZIP if you want browser integration. You can also paste a direct HTTP or HTTPS URL into the desktop app to download it.

The current Windows installer is unsigned. The Firefox XPI is available for temporary installation. Mozilla signing is required for permanent installation. [Mozilla’s add-on signing guide](https://support.mozilla.org/en-US/kb/add-on-signing-in-firefox)

## Features

- **Segmented transfers.** Use 1–32 connections per file when the server supports HTTP Range requests. The engine can split remaining work across free connections and writes each segment directly to its file offset.
- **Pause and resume.** Progress survives app restarts. The engine checks available server metadata when resuming and restarts a transfer if the source has changed.
- **Download queue.** Reorder jobs, adjust the number of simultaneous downloads, and pause, resume, or cancel transfers individually or in bulk. The queue displays speed, estimated time remaining, and the active connection count.
- **Bandwidth limits and scheduling.** Set a shared speed limit, schedule a single download, or define a recurring daily download window.
- **Browser handoff.** Capture eligible browser downloads automatically, use the context menu for a specific link, or paste a URL into the extension popup.
- **Clipboard and system tray.** Choose whether copied URLs are ignored, offered for download, or queued automatically. The app can continue working from the system tray when you close its window.

## Browser integration

The Windows app and extension settings currently use Turkish labels. The steps below give the corresponding menu names where needed.

### Firefox

1. Open **Browsers** (`Tarayıcılar`) in TaxDownload. Under **Mozilla Firefox**, choose **Register Native Messaging** (`Native kaydet`). If you already registered an earlier version, choose **Repair Native Messaging** (`Native kaydı onar`). Registration applies to your Windows user account.
2. In Firefox, open `about:debugging#/runtime/this-firefox`. Select **Load Temporary Add-on** and choose the release XPI or `extension/firefox/manifest.json`. Use **Open Extension Folder** (`Uzantı klasörünü aç`) in TaxDownload to find the manifest. [Mozilla’s temporary installation guide](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)
3. Open the TaxDownload popup. Check that the app is connected (`Bağlı`) and download capture (`İndirmeleri yakala`) is enabled. Use **Capture all file types** (`Tüm dosya türlerini yakala`) in the extension settings to remove the file extension filter.
4. Click an eligible download link. TaxDownload can start automatically and add the file to its queue. Firefox keeps the download when the Native Messaging host is unavailable.

Small files can finish in Firefox before the extension can pause them. To send a direct HTTP or HTTPS link to TaxDownload immediately, right-click it and choose **Download with TaxDownload** (`TaxDownload ile indir`). Reload the temporary add-on after restarting Firefox.

### Chrome and Edge

1. Extract the Chrome and Edge ZIP, or use the `extension/` directory from a source checkout.
2. Open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, and choose **Load unpacked**. Select the directory that contains `manifest.json`.
3. Open the extension popup and enable download capture. The first time it connects, TaxDownload asks whether to allow the extension. Choose **Allow** (`İzin ver`). The extension tries the local HTTP bridge first. Register Native Messaging in the app’s **Browsers** section if you want the browser to launch TaxDownload when it is closed.

## Run from source

Use Windows with Node.js 24 and npm.

```powershell
git clone https://github.com/Taxperia/taxdownload.git
cd taxdownload
npm ci
npm start
```

| Command | Purpose |
| --- | --- |
| `npm test` | Run the security and queue regression tests, then the smoke test. |
| `npm run smoke` | Test the download engine against a local HTTP server. |
| `npm run e2e` | Test the named pipe, Native Messaging host, and a local download with the app running. |
| `npm run ext:build` | Synchronize the shared extension files and build the ZIP and XPI in `dist-ext/`. |
| `npm run icons` | Regenerate the app, tray, and extension icons. |
| `npm run dist` | Build the Windows x64 NSIS installer in `dist/` and regenerate the extension packages. |

## Project layout

| Path | Purpose |
| --- | --- |
| [`src/main/`](src/main/) | Electron main process, tray, clipboard worker, IPC, and browser bridges. |
| [`src/main/engine/`](src/main/engine/) | Download tasks, range workers, throttling, queue, scheduler, and persistence. |
| [`src/main/native/`](src/main/native/) | Native Messaging registration, launcher, and named-pipe forwarding. |
| [`src/renderer/`](src/renderer/) | Desktop UI built with HTML, CSS, and JavaScript. |
| [`extension/`](extension/) | Shared extension sources and the Chromium Manifest V3 manifest. |
| [`extension/firefox/`](extension/firefox/) | Firefox manifest and shared files generated by `npm run ext:build`. |
| [`scripts/`](scripts/) | Tests, icon generation, and extension packaging. |

The desktop profile is normally under `%APPDATA%\TaxDownload`. It contains settings, download state, and Native Messaging registration files. See the [security policy](SECURITY.md) for details on what download data may be stored.

## Project resources

- [Logo gallery](logos/README.md) for all 20 concepts, individual PNGs, and generation prompts.
- [Contributing guide](CONTRIBUTING.md) for local development and pull requests.
- [Code of Conduct](CODE_OF_CONDUCT.md) for community participation and conduct reports.
- [Security policy](SECURITY.md) for supported versions, private reporting, and release guidance.
- [MIT License](LICENSE) for use, modification, and redistribution terms.
