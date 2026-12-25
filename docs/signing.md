# Signing the app

macOS remembers the mic and camera permission per code signature. An ad-hoc signed build gets a new signature every
time, so macOS asks again after each rebuild. A self-signed certificate keeps the signature stable. It is free and stays
on this Mac. It is not an Apple Developer ID, so the app can't be notarized, which doesn't matter for an app built and
run on this Mac.

`forge.config.mts` looks for a code-signing identity named exactly **`Speaking Coach Dev`**. If it finds one, the build
is signed with it and prints `Signed with "Speaking Coach Dev".` If not, the build is signed ad-hoc and prints a warning.
Speaking Coach is Podium's old name.

## 1. Create the certificate (once)

1. Open Keychain Access: press Cmd-Space, type `Keychain Access`, press Return. (It lives in
   `/System/Library/CoreServices/Applications/`.)
2. In the menu bar choose **Keychain Access › Certificate Assistant › Create a Certificate…**
3. Fill in:
   - Name: `Speaking Coach Dev` (exactly this, same capitals and spaces)
   - Identity Type: **Self Signed Root**
   - Certificate Type: **Code Signing**
   - Tick **Let me override defaults** (so it lasts longer than a year)
4. Click Continue. On the next screen set **Validity Period (days)** to `3650`. Click Continue.
5. Keep clicking Continue through the remaining screens without changing anything, until the last screen, where
   **Keychain** must be `login`. Then click Create, then Done.
6. Trust it for code signing: in Keychain Access, select the **login** keychain on the left, open the
   **My Certificates** tab, and double-click **Speaking Coach Dev**. Expand **Trust** and set **Code Signing** to
   **Always Trust**. Close the window and enter your Mac password when asked.
7. Check it in Terminal:

   ```sh
   security find-identity -v -p codesigning
   ```

   Expect a line ending in `"Speaking Coach Dev"` and `1 valid identities found`. If it says `0 valid identities found`,
   step 6 did not stick, so do it again.

## 2. Build signed

```sh
npm run make
```

- The output should say `Signed with "Speaking Coach Dev".`
- The first time, macOS asks whether `codesign` may use the key "Speaking Coach Dev". Enter your login password and
  click **Always Allow**. Otherwise it asks once for every file it signs.
- Check the signature:

  ```sh
  codesign -dv --verbose=2 out/Podium-darwin-arm64/Podium.app 2>&1 | grep Authority
  ```

  Expect `Authority=Speaking Coach Dev`. An ad-hoc build shows `Signature=adhoc` and no Authority line.

The DMG is at `out/make/dmg/arm64/Podium-0.1.0-arm64.dmg`.

## 3. Install and check that permissions survive a rebuild

1. Quit Podium if it is running. Open the DMG and drag **Podium** into **Applications** (replace the old copy if
   asked). Eject the DMG.
2. Optional, for a clean test: earlier ad-hoc builds may have left mic and camera entries. Clear them with:

   ```sh
   tccutil reset Microphone com.wahaj.speakingcoach
   tccutil reset Camera com.wahaj.speakingcoach
   ```

3. Open Podium from Finder (Applications). Open it from Finder, not Terminal: an app started from Terminal
   gets Terminal's permissions, so the test would prove nothing. If macOS says it can't check the app, allow it in
   **System Settings → Privacy & Security → Open Anyway**.
4. Record a short speech and click **Allow** when macOS asks for the microphone. Turn the camera on and click
   **Allow** when it asks for the camera.
5. Rebuild: make any small change (or none) and run `npm run make` again. Check that it says `Signed with "Speaking
   Coach Dev".` Reinstall from the new DMG as in step 1.
6. Open it from Finder again. Setup check should show Microphone and Camera as **Ready / Allowed**, and recording
   should start without a macOS prompt. If macOS asks again, the signature changed. Check step 2 of "Build signed".
