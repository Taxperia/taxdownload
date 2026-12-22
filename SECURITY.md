# Security Policy

TaxDownload handles files and browser download requests on your computer. This policy covers the Windows app, the browser extensions, and the packages distributed through this repository.

## Supported versions

Report issues against the latest published Windows release and the extension packages attached to that release when possible. The desktop app and extensions have separate version numbers. If you found the issue in an older release or a source checkout, include the affected version or commit and whether the issue still occurs on the current release. [Latest release](https://github.com/Taxperia/taxdownload/releases/latest)

## Report a vulnerability privately

Submit suspected security issues through GitHub’s [private vulnerability reporting form](https://github.com/Taxperia/taxdownload/security/advisories/new). You can also open **Security → Advisories → Report a vulnerability** in the repository. For a non-security bug or feature request, use the [public issue forms](https://github.com/Taxperia/taxdownload/issues/new/choose).

A useful private report includes the following information.

- The component affected, such as the Windows app, Firefox extension, Chromium extension, Native Messaging host, or a release package.
- The app and extension versions, Windows version, browser version, and installation method relevant to the issue.
- The conditions needed for the issue to occur and the unexpected action or data exposure you observed.
- A short example from your own Windows account, disposable test data, or a local test server. Use sanitized screenshots or log excerpts when they help explain the behavior.

Download URLs may contain access tokens or signatures. Remove credentials, cookies, private URLs, usernames, local paths, and personal information from attachments before sharing them. Keep the report and follow-up in the private advisory while remediation and disclosure are being coordinated.

## What to report

Useful reports include exposure of browser session data, unauthorized browser-to-app requests, unexpected access to local files outside the chosen download destination, unsafe handling of data that crosses the Electron preload or browser bridges, and integrity issues in official installer or extension packages. Contact the upstream maintainer for issues limited to an external browser, website, proxy, or dependency. Report the issue here if TaxDownload introduces or increases its impact.

## Browser integration and local data

- **Firefox** uses a Native Messaging host registered for the current Windows user. The host manifest identifies the allowed Firefox extension. The host forwards download requests to the app over a local named pipe.
- **Chrome and Edge** try the HTTP bridge bound to the local loopback address. The bridge accepts requests only from extensions that you approved in the app. The app and the extension prove knowledge of a shared key before any cookies are sent, so another program holding the port cannot collect them. Native Messaging is available as a fallback when registered.
- **Browser metadata** may include the download URL, cookies for the requested URL, the referring page, and the browser user agent. The app sends cookies only to the origin they were issued for and drops them when a redirect leaves it. Cookies of unfinished downloads are stored encrypted with the current Windows user’s protection, and are removed when the download completes.
- **Local state** includes settings and download records under the Windows user’s TaxDownload profile directory. Treat the profile and any diagnostics copied from it as private. The desktop app can also inspect copied links according to the configured clipboard setting.
- **Electron access** starts from a local renderer with context isolation and sandboxing enabled. Desktop operations go through the preload API and are handled by the main process.

## Release and installer guidance

Use packages published on the repository’s [Releases page](https://github.com/Taxperia/taxdownload/releases). The Windows installer for version 1.0.1 is unsigned. The Firefox package for that release is intended for temporary loading. Permanent installation in standard Firefox requires Mozilla signing. Report concerns about an official release asset using the private form and include the asset name and release tag. [Mozilla’s add-on signing guide](https://support.mozilla.org/en-US/kb/add-on-signing-in-firefox)

## Coordinated disclosure

Maintainers use the private advisory to ask for clarification, assess impact, and coordinate a fix where appropriate. A public advisory may record affected versions and mitigation steps after remediation. Let the maintainers know in the private report if you prefer to be credited or to remain anonymous.
