# Contributing to TaxDownload

Focused bug fixes, browser compatibility improvements, accessibility fixes, and documentation updates are welcome. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Issues and feature requests

Use the [issue forms](https://github.com/Taxperia/taxdownload/issues/new/choose) for public bug reports and feature requests. For a download problem, include the TaxDownload version, Windows version, browser and extension versions when applicable, and whether the job was added directly or handed off by the browser. Use a public test URL or a local fixture in place of private links. Report suspected vulnerabilities through the private channel described in [SECURITY.md](SECURITY.md).

## Local development

Use Windows with Node.js 24 and npm. Fork the repository, clone your fork, and create a branch from `main`.

```powershell
npm ci
npm start
```

| Change | Suggested checks |
| --- | --- |
| Download engine, queue, or scheduler | Run `npm run smoke` and check pause, resume, and file integrity where relevant. |
| Named pipe or Native Messaging | Run `npm run e2e` with TaxDownload open using a disposable Windows user profile. The test adds a local fixture to the running app’s download queue. |
| Browser extension | Edit the shared files in `extension/`, run `npm run ext:build`, then reload and test the affected extension. Firefox-specific manifest changes belong in `extension/firefox/manifest.json`. |
| Installer or packaging | Run `npm run dist` and test the relevant Windows installer flow. |
| UI or documentation | Check the affected flow against the app and extension you tested. Include screenshots for visual changes when they help reviewers. |

The registry test in `scripts/register-test.js` writes Native Messaging settings for the current Windows user. Use a disposable Windows user account when testing registration, repair, or replacement of an existing host.

## Pull requests

1. Explain the problem, the intended behavior, and the part of TaxDownload affected.
2. Keep the change focused. Update the documentation when setup, behavior, or data handling changes.
3. List the commands and manual checks you ran. For browser handoff changes, note which browsers you checked and what happens when the app is open, closed, or unreachable.
4. Describe changes to extension permissions, IPC, installer behavior, or stored download data when relevant.
5. Keep dependencies, build output, local app profiles, signing material, and sensitive links out of the commit.

Contributions are submitted under the [MIT License](LICENSE).
