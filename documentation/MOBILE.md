# AppForge for Android and iOS (feature #40)

`source/mobile/` is a native app (Capacitor 8) for your own AppForge server. The first time, people enter your AppForge address (for example `apps.example.com`). The app then:

- checks it really is AppForge (it calls `GET /health`)
- remembers it, and opens it
- shows the normal AppForge app: sign in, apps, forms, reports, the portal, the AI assistant

It runs in the phone layout. Photo and file fields can take a picture with the camera. People stay signed in between uses. If the server can't be reached, the app shows its own page with **Try again** and **Change the address**.

- **Release builds** only connect to `https://` addresses. Plain `http://` is refused with an explanation, and WebView debugging is off.
- **Test builds** (`APPFORGE_ALLOW_HTTP=true`) also allow `http://` (for an emulator → `http://10.0.2.2:3000`) and turn WebView debugging on. Never publish a test build.

## Android

**Needs:**
- Node 18 or newer
- the Android SDK (Android Studio, or the command-line tools) with platform 36 and build-tools 35
- a JDK:
  - **JDK 21**, or
  - **JDK 17 plus any JDK 21 or newer**: `scripts/gradle.js` runs Gradle on 17 and compiles with the newer one automatically

```bash
cd source/mobile
npm install
npm run android:release
```

- That produces `android/app/build/outputs/bundle/release/app-release.aab` (for Google Play).
- `npm run android:debug` builds a debug APK.
- Set `APPFORGE_URL=https://apps.example.com` to pre-fill the address for your organisation.

**Signing for Google Play:** create your own upload key once and keep it safe; losing it means you can't update the app.

```bash
keytool -genkeypair -v -keystore appforge-upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload
```

Then create `android/keystore.properties`. It's excluded from git, as are `*.jks` files. Never commit it.

```
storeFile=../../appforge-upload.jks
storePassword=…
keyAlias=upload
keyPassword=…
```

Without that file, release builds are produced unsigned. That's how they were built and checked here: no key was created on your behalf.

`scripts/gradle.js` also handles two Windows problems:

- **Antivirus or company proxies that re-sign HTTPS:** Java is told to trust the Windows certificate store, the same trust your browser uses.
- **"Unable to establish loopback connection":** Java is given a short folder for its internal socket.

## iOS

The Xcode project is in `source/mobile/ios` (Swift Package Manager, no CocoaPods). Building needs **a Mac with Xcode 16 or newer**, and an Apple Developer account to install on phones or publish:

```bash
cd source/mobile
npm install
node scripts/configure.js
npx cap sync ios
npx cap open ios
```

In Xcode, choose your team under *Signing & Capabilities*, then use Product → Archive to publish.

- The camera and photo-library permission texts are already in `Info.plist`.
- iOS only allows `https://` servers by default, which suits AppForge in production.
- For a test against a plain-`http://` server, add an App Transport Security exception for that host locally.

## Push notifications on phones

In the app, people see the in-app 🔔 notifications, which are checked every 30 seconds while AppForge is open. Web Push (#49) doesn't reach Android WebViews or iOS apps. Notifications on the phone's lock screen need Firebase Cloud Messaging (Android) or APNs (iOS), each with your own Firebase project or Apple key. This is not set up (BLOCKED: needs your accounts). The Android project already includes the Google Services plugin, which activates when you add your `google-services.json`.

## Tests

| Command (in `source/mobile`) | What it checks |
|---|---|
| `npm test` | The connect screen in headless Chrome (3 tests). Release: https only; `http://`, `javascript:`, `file://` and addresses with passwords are refused with a message. Test build: `http://` allowed, the `/health` check, the address remembered and reopened, "Use a different address", a preset address. |
| `npm run test:android` | **The real app on an emulator or USB device** (5 tests). Build a test APK first: `APPFORGE_ALLOW_HTTP=true npm run android:debug`. It installs the APK, starts it, and drives its WebView. |

The `test:android` checks:

- the connect screen appears
- wrong addresses are explained, including a server that isn't AppForge
- connecting opens AppForge; signing in and adding a record reaches the server
- reopening the app goes straight back, still signed in
- with the server down, the offline page appears and "Change the address" works

Screenshots are saved in `test/screenshots/`.

**Results on this PC** (2026-11-25, Android 14 emulator, a new `appforge_test` AVD without a screen lock):

- `npm test`: 3/3
- `npm run test:android`: 5/5
- the release build compiles: unsigned, not debuggable, no plain-HTTP setting, `allowHttp: false`

An emulator with a screen-lock PIN keeps its storage locked after a cold boot, and apps can't start until it's unlocked. The test detects this and says so.

**Not tested here:**
- a physical phone
- installing a signed release build
- the camera capture itself (the file chooser is the system's)
- iOS (needs a Mac)
