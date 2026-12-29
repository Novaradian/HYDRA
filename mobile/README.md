# HYDRA for Android and iOS

This folder is the phone version of HYDRA 0.8. It is the same app as the newest desktop build (PDF import,
drop-on-line, your own line colours, any-model API key, electric simulation on) with the phone screens
(phone UI v2: Circuit, Panel, Graphs, Alarms, More) and touch controls. GitHub builds the phone apps for you,
so you don't need Android Studio or a Mac.

## 1. Put this version on GitHub

The zip holds the whole repository (desktop app, phone app, tests, docs), not only this folder.

1. Unzip `HYDRA-0.8-mobile-repo.zip`. It makes one folder, `HYDRA`.
2. Copy everything inside that folder over your local copy of `Novaradian/HYDRA` (say Yes to replace files).
   No local copy yet? In GitHub Desktop use **File > Clone repository** first.
   Keep the hidden `.github` folder: it holds the build instructions. On a Mac press Cmd+Shift+. in Finder to see it.
3. Commit and push to `main`, with GitHub Desktop or:
   ```
   git add -A
   git commit -m "HYDRA 0.8 phone app"
   git push
   ```
   The web page upload ("Add file > Upload files") takes at most 100 files at a time and can drop the hidden
   `.github` folder, so GitHub Desktop or git is the easier way.

## 2. Let GitHub build the apps

The push starts the build by itself. To start it by hand: open the repository on GitHub, click the **Actions** tab,
pick **Build HYDRA (Android + iOS)** on the left, then **Run workflow**.

When the run has a green tick, open it and scroll to **Artifacts**:

| Artifact | What is inside |
|---|---|
| `HYDRA-android` | `HYDRA-0.8.2.apk`, the Android app |
| `HYDRA-ios` | `HYDRA-0.8.2-ios-unsigned.ipa`, the iPhone app without an Apple signature (only when you tick the iPhone box in **Run workflow**) |

Artifacts are kept for 90 days and need you to be signed in to GitHub.

### Make it a Release (download link for everyone)

Create a release on GitHub (**Releases > Draft a new release**) with a new tag that starts with `v`, for example
`v0.8.2`, and publish it. That starts this build, which attaches the APK to the release. For the iOS file, use **Run workflow**, choose the tag and tick the iPhone box. The Windows build
(`desktop.yml`) starts when the tag is pushed and attaches HYDRA.exe, the installer and the MSI; if those don't
appear on the release, run **Build HYDRA (Windows)** from the Actions tab or push the tag with git
(`git tag v0.8.2` then `git push origin v0.8.2`). The phone app takes its version
number from the tag (`v0.8.2` gives version 0.8.2). If you reuse an existing tag, the new files are added to
that release.

## 3. Install on Android

1. Download `HYDRA-<version>.apk` on the phone (from the release, or unzip the `HYDRA-android` artifact).
2. Open it. Android asks to allow installs from that app (Chrome or Files): allow it, go back, tap **Install**.
3. Play Protect may warn that it doesn't know the app, because it is not from the Play Store: tap
   **More details > Install anyway**.

Android 7.0 or newer. Your projects are kept in the app's own storage; use **More > Share project file** to send a
`.hydra` file anywhere (Drive, WhatsApp, mail), and **Open** to bring one in.

### Updates install over the old app only with the same key

Without the secrets below, each build signs the APK with a new throw-away key. The APK installs fine on any phone,
but the next build can't be installed over it: Android says "App not installed". Then you would need to uninstall
the old one first, which deletes the projects stored inside the app, so share them out first.

To sign every build with the same key, make one key once on a PC that has Java (the JDK) installed:

```
keytool -genkeypair -v -keystore hydra-release.jks -alias hydra -keyalg RSA -keysize 2048 -validity 10000
```

Keep `hydra-release.jks` and its password safe; if they are lost, updates of the installed app are not possible.
Then on GitHub open **Settings > Secrets and variables > Actions > New repository secret** and add:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the file as text: `base64 -w0 hydra-release.jks` (Linux), `base64 -i hydra-release.jks` (Mac), or in PowerShell `[Convert]::ToBase64String([IO.File]::ReadAllBytes("hydra-release.jks"))` |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
| `ANDROID_KEY_ALIAS` | `hydra` (the alias above) |
| `ANDROID_KEY_PASSWORD` | the key password, if you gave a different one |

To build a signed APK on your own PC with the same key, set these for the window (cmd shown) and build the release APK.
`gradlew assembleDebug` always signs with the debug key, so it can't update an APK signed with the release key.

```
set HYDRA_KEYSTORE_FILE=D:\keys\hydra-release.jks
set HYDRA_KEYSTORE_PASSWORD=your keystore password
set HYDRA_KEY_ALIAS=hydra
cd android && gradlew assembleRelease
```

The APK is `android/app/build/outputs/apk/release/app-release.apk`. `HYDRA_KEY_PASSWORD` is only needed when the key
has its own password; `HYDRA_KEYSTORE`, `HYDRA_STORE_PASS` and `HYDRA_KEY_PASS` work as shorter names. If
`HYDRA_KEYSTORE_FILE` points to a file that doesn't exist, the release build stops with an error instead of signing
with the debug key. Never put the `.jks` file or the passwords in the repository (`.gitignore` leaves out `*.jks`).

## 4. iPhone and iPad

The iOS build runs, but Apple only lets an app open on an iPhone when it is signed with an Apple account. So the
file from a build without Apple secrets (`-ios-unsigned.ipa`) can't be installed by tapping it. Two ways:

- **Paid Apple Developer account** (99 USD a year): make an Apple Distribution certificate and an Ad Hoc
  provisioning profile for the app ID `io.github.novaradian.hydra` with your iPhones registered, then add these
  secrets. The next build makes `HYDRA-<version>-ios.ipa`, which installs on those iPhones (and the same account
  is the way to TestFlight and the App Store later).

  | Secret | Value |
  |---|---|
  | `IOS_CERT_P12_BASE64` | the certificate exported from Keychain as .p12, as base64 |
  | `IOS_CERT_PASSWORD` | the .p12 password |
  | `IOS_PROFILE_BASE64` | the .mobileprovision file, as base64 |
  | `IOS_TEAM_ID` | your 10-character team ID (developer.apple.com > Membership) |
  | `IOS_EXPORT_METHOD` | optional: `ad-hoc` (default), `app-store-connect`, `development` or `enterprise` |

- **Without paying**: tools such as Sideloadly or AltStore re-sign the unsigned .ipa with your own Apple ID from a
  PC. With a free Apple ID the app stops opening after 7 days and has to be signed again.

iOS 15 or newer. Projects are in the Files app under **On My iPhone > HYDRA**.

## 5. Using your AI key on the phone

**More > AI** (or the AI button) works as on the desktop: Claude (Anthropic), OpenAI, or any OpenAI-compatible
model by its address (OpenRouter, Groq, a local Ollama or LM Studio on your Wi-Fi). The key stays on the phone,
in the Android Keystore or the iPhone Keychain, and is sent only to the AI service you chose. Plain `http://`
addresses are allowed only for your own network; internet addresses need `https://`.

## What is in this folder

| Path | What it is |
|---|---|
| `build.mjs` | builds the HYDRA web app (`../app`) for the phone into `www/` |
| `src/native.ts` | the phone side of HYDRA's file, share and AI commands (the desktop gets these from HYDRA.exe) |
| `src/ai_url.ts` | AI server address rules, the same as HYDRA.exe |
| `android/`, `ios/` | the Android and Xcode projects (Capacitor 8) |
| `test/run.mjs` | tests that need no phone: `npm test` |
| `tools/make-icons.py` | makes the app icons and splash screens from HYDRA's logo in `tools/logo/` (needs Pillow and cairosvg) |
| `../app/src/mobile/` | the phone screens (`Phone.tsx`, `mobile.css`) |
| `../.github/workflows/mobile.yml` | the GitHub build |

Build on your own PC (needs Node 22+, JDK 21, plus Android Studio for Android or Xcode on a Mac for iOS):

```
cd app && npm ci --include=dev && cd ../mobile && npm ci --include=dev
npm run sync            # builds www/ and copies it into android/ and ios/
npx cap open android    # or: npx cap open ios
```

- Use `npm ci --include=dev`. If `NODE_ENV=production` is set on the PC, plain `npm ci` leaves out esbuild and the
  other build tools, and `build.mjs` stops with a message saying so.
- Gradle 8.14 needs JDK 21. Android Studio's own bundled Java (JDK 25 in recent versions) does not work with it:
  set **Settings > Build, Execution, Deployment > Build Tools > Gradle > Gradle JDK** to a JDK 21 folder, and for
  `gradlew` in a terminal set `JAVA_HOME` to that same folder.

The phone layout also opens in a desktop browser: build the web app and open `HYDRA.html?phone`.

## Choices made for this build

- App ID `io.github.novaradian.hydra`, name HYDRA, version 0.8.2 (code 802); a `v` tag sets both.
- Android 7.0+ (API 24), built for Android 16 (API 36). iOS 15+.
- Without a signing secret, the APK is signed with a debug key so it still installs.
- The app always uses the phone layout, on tablets too (turned sideways, the page buttons move to the left side).
  In a web browser, HYDRA picks the phone layout on a phone-sized touch screen, and **More > Desktop layout** switches back.
- Bottom bar: **Circuit · Code · + · Run · More**. Circuit has a Hydraulic | Electric switch at the top; Run has
  Panel | Graphs | Alarms; More starts with Calculator, Part library, Export and Share.
- Not editing: one finger pans the circuit, two fingers zoom, a tap selects, long-press for Properties. Press **Edit**
  (or **+**) to move parts, draw lines and add parts (a part follows your finger and goes down when you tap
  **Place**); long-press then opens the full part menu. Starting Edit stops the simulation.
- The canvas shows no border or title block while you work; exports have them (switch in Export), and
  **More > Display > Drawing sheet while working** shows them on the canvas too.
- **Full screen** (button on the right of the canvas) hides every bar but the simulation controls.
- **More > About > Error log** lists errors the app ran into, with Share, so a phone test can report them
  without a PC debugger.

## What was and was not checked

Checked here (see `mobile-test-results/` next to the zip): the app's type check and build; the phone build;
every earlier test suite on the old and new code; a phone-screen test in a simulated browser (open a sample, run,
the bottom bar, Hydraulic | Electric, Run tabs, Code, More, Properties, full screen, edit, add and place a part,
long press, back button, pinch zoom); the AI address rules;
and the GitHub workflow with GitHub's own checker (actionlint).

Not checked: the Android and iOS builds themselves (Google's Android tools can't be downloaded here, and iOS needs
a Mac), and the app on a real phone or in a real browser. The first GitHub run is the first real Android and iOS
build, so look at the Actions tab after the push. If a step fails, the log on GitHub shows which one.
