# Native apps (iOS and Android)

Aline ships as a PWA and as native iOS/Android apps built with
[Capacitor](https://capacitorjs.com) 9. Both use **one codebase**: the native apps bundle
the same `dist/` build into a WebView. Everything stays on the device. The data is in the
WebView's IndexedDB, notifications are scheduled locally, and the apps call no server
(optional sync excepted, see "Limitations").

| | Web / PWA | iOS app | Android app |
|---|---|---|---|
| Service worker | yes (offline, updates) | no (files are in the app bundle) | no |
| Reminder notifications | only while a tab is open | OS-scheduled, also when closed | OS-scheduled, also when closed |
| Haptics | `navigator.vibrate` (Android browsers), best-effort switch trick (iOS Safari) | Taptic Engine | system haptics/vibrator |
| Back button | browser | n/a | closes dialog → history back → exits app at start screen |

## Project layout

- `capacitor.config.ts`: app id, name, plugin settings.
- `android/` and `ios/`: generated native projects. **Commit them.** Build outputs, the
  copied web assets (`android/app/src/main/assets/public`, `ios/App/App/public`) and
  `local.properties` are git-ignored.
- `src/platform/`: platform detection (`isNative()`, `platform()`), safe-area CSS
  variables, the Android back button, the status bar, and the native reminder scheduler.
- `src/app/haptics.ts`: `haptic(kind)` / `hapticImpact(weight)`, native or web fallback.
- `src/app/notifications.ts`: permission API for both worlds (`notificationSupport`,
  `requestNotificationPermission`).
- `scripts/make-native-icons.mjs`: app icons, notification icon and splash images,
  generated from `design/icon/aline-icon.svg`.

### App id

`appId` is `app.aline.local`. You can change it before the first store upload. To change
it, edit `capacitor.config.ts`, `android/app/build.gradle` (`namespace`, `applicationId`),
the Java package of `MainActivity`, and the iOS target's *Bundle Identifier* in Xcode. You
can also delete `android/` and `ios/` and re-create them (see below). After the first store
upload you cannot change the id.

## npm scripts

| Script | What it does |
|---|---|
| `npm run cap:sync` | `npm run build`, then copy `dist/` and the plugin list into both native projects |
| `npm run android:build` | `cap:sync`, then `./gradlew assembleDebug` → debug APK |
| `npm run ios:open` | `cap:sync`, then open the Xcode project |
| `npm run icons:native` | regenerate the native icons and splash images from the master SVG |

Run `npm run cap:sync` after every web change you want to see in the native apps.

## Android

### Requirements

- Android SDK with **SDK Platform 37** and recent build-tools. Capacitor 9's template uses
  `compileSdkVersion = 37` (see `android/variables.gradle`). If you have accepted the SDK
  licences, Gradle installs a missing platform automatically.
- **JDK 21** for Gradle. Newer JDKs (for example 27) are not supported by the Android
  Gradle Plugin. Without Android Studio:

  ```sh
  brew install openjdk@21
  export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
  ```

- `android/local.properties` with `sdk.dir=/path/to/Android/sdk`, or `ANDROID_HOME` set.
  `npx cap add android` writes this file. It is git-ignored.
- About 2 to 3 GB of free disk space for the first build: the Gradle distribution, the
  Android Gradle Plugin and the AndroidX dependencies go into `~/.gradle`.

### Build and install (sideload)

```sh
npm run android:build
# APK: android/app/build/outputs/apk/debug/app-debug.apk
adb install -r android/app/build/outputs/apk/debug/app-debug.apk   # or copy the APK to the phone
```

On the phone, allow "Install unknown apps" for the app you open the APK with. Debug APKs
are signed with the local debug key. For a release build, create a keystore and configure
`signingConfigs` in `android/app/build.gradle`, or use Android Studio's
*Generate Signed App Bundle/APK*.

To debug the WebView, open `chrome://inspect` in desktop Chrome while a debug build runs.

### Android specifics

- **Notification permission** (Android 13+): Aline asks for it when you enable
  notifications in *Einstellungen* or in the reminder centre.
- **Exact alarms:** the manifest declares `USE_EXACT_ALARM`, which Android 13+ grants
  automatically. With it, reminders fire on the minute, also in Doze
  (`allowWhileIdle`). Google Play allows this permission only for apps whose core
  function is alarms, reminders or calendars. If a Play review rejects it, remove it. Aline
  never opens the "Alarms & reminders" settings screen by itself. Without the permission it
  schedules *inexact* alarms, which can arrive a few minutes late.
- **After a reboot**, the plugin restores the scheduled notifications
  (`RECEIVE_BOOT_COMPLETED`).
- Notifications use the channel **"Erinnerungen"** (high importance, private on the lock
  screen). Users can change sound and vibration per channel in the system settings.
- **Back button / gesture:** closes the topmost menu or dialog. Otherwise it goes back in
  the in-app history. At the start screen it exits the app.
- **Backups:** `allowBackup="false"` and the data-extraction rules exclude all app data
  from Google cloud backup and device-to-device transfer. Data stays local. Use Aline's
  own export/backup to move data to a new phone.

## iOS

### Requirements

- A Mac with **Xcode** (Command Line Tools alone are not enough). The project uses Swift
  Package Manager and needs no CocoaPods.
- An Apple ID added in Xcode → Settings → Accounts.

### Build and run

```sh
npm run ios:open        # builds the web app, syncs, opens ios/App/App.xcodeproj
```

In Xcode, select the *App* target → *Signing & Capabilities* → choose your team, then pick a
device or simulator and press Run.

- **Free Apple ID (personal team):** you can run the app on your own devices, but the
  signature expires after **7 days**. After that, run it from Xcode again. Limits: a few
  apps per device, no TestFlight, no App Store.
- **Paid Apple Developer Program (99 USD/year):** 1-year signing, **TestFlight** and **App
  Store** distribution (Product → Archive → Distribute).

### iOS specifics

- **Notification permission:** iOS shows its permission prompt the first time you enable
  notifications in Aline. If you deny it, you can only turn notifications back on in the
  iOS Settings app (Aline then shows "blocked").
- Notifications also appear while the app is in the foreground (banner, sound, list).
- The notification actions **"Erledigt"** and **"In 10 Min."** open the app briefly
  (`foreground: true`), so the change goes into the local database reliably. An action
  handled purely in the background could get lost, because the WebView might not run.
- The status bar follows the app theme: dark icons on the light theme, light icons on the
  dark theme.

## Reminders and notifications

`src/platform/nativeReminders.ts` keeps the OS schedule in step with the database:

- The database is the single source of truth. Each of the following events triggers a
  reconciliation, debounced and single-flight:
  - a change to reminders or settings (any screen, sync, backup import, a notification
    action), detected with a Dexie `liveQuery`,
  - app start,
  - each return to the foreground (`appStateChange`).
- The plan comes from a pure function (`planNotifications` in `src/platform/reminderSchedule.ts`):
  - It covers **active** reminders only. The pending occurrence fires at its due time
    (snooze time if snoozed).
  - **Recurring reminders are scheduled as individual occurrences.** The plan does not
    use OS repeat rules, so the app's own recurrence rules apply: weekdays, intervals,
    `until`, month-end clamping, and DST-stable wall-clock times.
  - The plan has a **bounded horizon**: at most **64** notifications (the soonest first),
    within 35 days. iOS keeps only the 64 soonest pending local notifications per app.
    Each app start or return to the foreground tops the plan up again.
  - Notification **ids are stable** (a hash of reminder id + occurrence). Re-planning is
    idempotent, and only changed entries are cancelled or re-scheduled
    (`diffSchedule`).
- **Done, deleted, or notifications switched off:** the pending OS notifications are
  cancelled, and delivered notifications that are now stale are removed from the
  notification centre.
- **Tapping a notification** opens the source: tasks go to `/tasks?task=…`, habits to
  `/habits/:id`, notes to `/notes/:id`, and other reminders to `/reminders?r=…`.
- **Actions:**
  - "Erledigt" acknowledges the reminder (a recurring one moves on to its next
    occurrence). It does not complete a linked task.
  - "In 10 Min." snoozes the reminder for 10 minutes.
- Task and habit reminders are ordinary reminders with `sourceType` `task` or `habit`, so
  they need no special handling.
- **Web/desktop:** unchanged. Browser notifications appear only while Aline is open. The
  in-app reminder centre is the reliable fallback everywhere.

Platform limits to keep in mind:

| | iOS | Android |
|---|---|---|
| Max pending | 64 per app (the OS drops the rest) | no hard limit; Aline still caps at 64 |
| Timing | exact | exact with `USE_EXACT_ALARM`/`SCHEDULE_EXACT_ALARM`, otherwise inexact (minutes late) |
| Battery savers | — | some vendors (Xiaomi, Huawei, …) kill alarms of "unused" apps. Disable battery optimisation for Aline if reminders go missing |
| If the app is not opened for a long time | the schedule runs out after 64 occurrences or 35 days | same |

## Haptics

`haptic(kind)` keeps its API. Feature code calls it as before.

| kind | Native (iOS + Android) | Android browser | iOS Safari / PWA |
|---|---|---|---|
| `light` | `impact(Light)` | `vibrate(10)` | switch-checkbox tick (best effort) |
| `selection` | `selectionChanged()` | `vibrate(8)` | tick |
| `success` / `warning` / `error` | `notification(Success/Warning/Error)` | short patterns | tick |
| `hapticImpact('light'|'medium'|'heavy')` | `impact(Light/Medium/Heavy)` | 10/18/28 ms | tick |

The setting *Haptisches Feedback* turns all of them off. With *reduced motion*, the light
ticks (`light`, `selection`, `hapticImpact('light')`) stay silent. Outcomes (success,
warning, error) still play. Calls never throw and never wait for the plugin. On Android the
user's system setting "Touch feedback" can also mute haptics.

## Safe areas, keyboard, status bar

- `index.html` uses `viewport-fit=cover` and `interactive-widget=resizes-content`.
- `src/platform/native.css` exports `--safe-top`, `--safe-right`, `--safe-bottom` and
  `--safe-left` on `:root`. The layout uses them. On Android, Capacitor's SystemBars
  plugin (`insetsHandling: 'css'`) makes the WebView edge-to-edge and injects
  `--safe-area-inset-*` for old WebViews. Elsewhere, `env(safe-area-inset-*)` applies.
- On native, `<html>` gets the class `native` and `data-platform="ios|android"`; on web,
  it gets `data-platform="web"`.
- Keyboard: the iOS WebView resizes natively. On Android, `resizeOnFullScreen` keeps
  inputs visible in edge-to-edge mode.

## Icons and splash

`npm run icons:native` renders all of the following from `design/icon/aline-icon.svg`:

- Android: legacy, round and adaptive icons (foreground, background and monochrome
  layers for themed icons), the notification icon `ic_stat_aline`, and the pre-Android-12
  splash images.
- iOS: the 1024 px opaque app icon and the launch images.

If you re-create a platform with `npx cap add`, run `npm run icons:native` again.

## Re-creating the native projects

```sh
rm -rf android ios
npm run build
npx cap add android && npx cap add ios
npm run icons:native
```

Then re-apply these manual changes:

- In `android/app/src/main/AndroidManifest.xml`:
  - the backup attributes,
  - `USE_EXACT_ALARM`.
- `android/app/src/main/res/xml/data_extraction_rules.xml`.
- In `android/app/src/main/res/values/styles.xml` and `values/ic_launcher_background.xml`:
  the splash colour.
- The Gradle `-bin` distribution in `android/gradle/wrapper/gradle-wrapper.properties`.
- `CFBundleDevelopmentRegion` = `de` in `ios/App/App/Info.plist`.

## Limitations

- **Sync** (`src/sync`) calls the relative path `/api`. Inside the apps the origin is
  `capacitor://localhost` (iOS) or `https://localhost` (Android), so sync with a self-hosted
  server does not work in the native apps until the API base URL can be configured. The
  local-only use is unaffected.
- Several in-app texts in the reminder centre still describe the web behaviour ("only
  while Aline is open"). `scheduledNotificationsAvailable()` in `src/app/notifications.ts`
  tells the UI when OS-scheduled notifications are available, so it can choose the
  native wording.
- No push notifications. They are not needed, because everything is local.

## What was tested here

Environment: macOS with Command Line Tools (no Xcode), Android SDK without emulator images,
Homebrew OpenJDK 21, and little free disk space.

- ✅ Unit tests:
  - `src/platform/reminderSchedule.test.ts`: plan, horizon, ids, diff, stale delivered.
  - `src/platform/nativeReminders.test.ts`: reconciliation against a mocked plugin and a
    real Dexie, actions, permission API.
  - `src/platform/backButton.test.ts`: back button and status-bar mapping.
  - `src/app/haptics.test.ts`: native mapping with a mocked `@capacitor/haptics`, and
    the web fallback.
- ✅ `tsc -b --noEmit`, `npm run build`, `npx cap add android|ios`, `npx cap sync`.
- ✅ `./gradlew assembleDebug` with `JAVA_HOME` set to JDK 21 produced
  `android/app/build/outputs/apk/debug/app-debug.apk` (about 5.4 MB, minSdk 26,
  target/compileSdk 37). Gradle installed SDK Platform 37 and Build-Tools 36.0.0
  automatically. `aapt dump badging` confirmed the package id, label, adaptive icon,
  permissions and bundled web assets.
- ❌ iOS build: Xcode is not installed. The Xcode project was generated (SPM) but not
  compiled.
- ❌ No test on a device or emulator. Check these by hand on real devices:
  - notification delivery while the app is closed,
  - the notification actions,
  - the back button,
  - the safe areas,
  - haptics.
