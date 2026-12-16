# Fraymus desktop and mobile app (step 16)

A window that opens your Fraymus box and nothing else. It keeps one thing: the box's address
(`https://…:8443`, from the box's **Devices** page), in its config folder (`box.json`). Your sign-in,
chats and files stay on the box, exactly as in a browser.

- The window may show the app's own connect page and pages from that one address. Any other link is refused.
- The box's pages get no app commands. Only the local connect page may set, read or forget the address
  (`capabilities/connect.json`), and each command checks where it was called from as well.
- The box's certificate is checked by the system. Install the box's certificate authority on the computer
  once, after checking its fingerprint against the Devices page (the page has the steps for each system).

## Build and run

Needs Rust (stable) and, on Linux, WebKitGTK:

```bash
sudo apt-get install libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev   # Linux only
cargo test --manifest-path desktop/src-tauri/Cargo.toml          # the address check and the window guard
cd desktop/src-tauri && npx --yes @tauri-apps/cli@2.13.1 build    # bundles in target/release/bundle/
```

On macOS and Windows the system already has the web view. A tag `v*` builds Linux, Windows and macOS
bundles in CI (`.github/workflows/release.yml`) and attaches them to the GitHub release. They are not
signed: macOS will say the developer cannot be verified (right-click › Open the first time), and Windows
SmartScreen will warn. To sign, add your Apple Developer ID and Windows code-signing certificate as
repository secrets as Tauri's signing guide describes; nothing here holds a key.

## Phone

The phone path is the installable web app: open the box's network address in Safari or Chrome, install
the box's certificate, sign in, then Add to Home Screen (iPhone) or Install app (Android). That needs no
app store.

The same Rust code is ready for Tauri's Android and iOS builds (`run()` is the mobile entry point; on a
phone the app opens on the connect page with the box filled in). Building them needs Android Studio or
Xcode on your Mac:

```bash
cd desktop/src-tauri
npx --yes @tauri-apps/cli@2.13.1 android init && npx --yes @tauri-apps/cli@2.13.1 android build   # Android Studio, SDK and NDK
npx --yes @tauri-apps/cli@2.13.1 ios init && npx --yes @tauri-apps/cli@2.13.1 ios build           # Xcode and an Apple developer team
```

On an iPhone, the app trusts the same certificates as Safari once the box's certificate has full trust.
Android is different: Chrome trusts certificates you install, but apps do not unless they say so. After
`android init`, the Android app needs a network security config that trusts user certificates for the
box's name only (`<domain-config>` with your box's name and `<certificates src="user"/>`); without it the
app cannot open the box. The web app in Chrome does not need this.
