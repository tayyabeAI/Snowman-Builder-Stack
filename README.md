# Snowman Builder Stack — Android 16 target (API 36)

The earlier `SnowmanBuilderStack_Experimental.apk` used **targetSdk 28**, which
triggers Android's warning about missing recent privacy protections. **Do not
attempt to fix this by bypassing Android's security protections.**

This source project targets Android 16 (`targetSdk 36` and `compileSdk 36`) with
Android Gradle Plugin 8.13.0, Gradle 8.13, and JDK 17. It uses a standard
Android WebView to run the bundled offline HTML5 Canvas game. No INTERNET
permission or external runtime libraries are declared. This project has NOT
been compiled on an actual Android SDK in the current environment, so it is
not yet an installable APK and no Android-device claim is made.

## Recommended: Get an APK using GitHub Actions

1. Create a **new private** GitHub repository for this game. Do not upload to
   an unrelated game repository. Unzip this folder and upload/commit its
   contents to the new repository root, including `.github/workflows/`.
2. Open repository **Actions** > **Build Android 16-targeted test APK** >
   **Run workflow**. A push to `main` also starts the workflow.
3. Wait for the workflow to finish successfully; it verifies the compiled
   manifest targets Android API 36. Download the
   `Snowman-Builder-Stack-Android36-APK` artifact from the completed run,
   unzip the artifact, then transfer `app-debug.apk` to your Android phone.
4. This APK is for **personal testing only** (debug signed). Android may still
   ask for confirmation when installing APKs from outside Play Store.

## Alternative: Android Studio

Open this directory as a project, use JDK 17 and install Android SDK 36,
then `Build > Build Bundle(s) / APK(s) > Build APK(s)`. The official debug
APK will be at `app/build/outputs/apk/debug/app-debug.apk`. The Android Studio
installation may need to provision Gradle 8.13 if not already available.

## Safety, versioning, and limitations

- APK identifier: `com.snowman.builderstack`; versionCode 2.
- Minimum Android: 8.0 (API 26). Target: Android 16 (API 36).
- No INTERNET permission, network resource loading disabled, and only bundled
  local `file:///android_asset/index.html` is opened. The WebView is limited
  to its assets with general file and content access disabled.
- JavaScript and DOM storage stay enabled because the game needs them.
- Game HTML unchanged byte-for-byte from verified input.
- **Uninstall the previous experimental APK before installing the new debug
  build if Android reports signature mismatch.** Different signing keys
  cannot update one another. Uninstalling may remove previous Best Score.
- **Not yet verified**: successful Android Studio/CI build, install, actual
  Android WebView performance, audio, orientation, and safe-area behavior.
- A debug APK is NOT a Google Play release. A production release needs a
  signed AAB, app-review requirements, and actual device testing.
- No real rewarded-ad integration exists; Continue is simulated.
