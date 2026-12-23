# Installable browser app

Promi can be installed from a supported browser for a standalone app window. Open **Settings → App → Name & icon** to choose its app name and icon color, then **Save app identity**. This is built into the browser host, not a plugin.

The icon always uses the standard Promi emblem. The accent starts from the current interface accent when you first open the editor; saving makes it a persistent default for this address. You can choose a separate icon color instead. This shifts the emblem's hue while retaining its shading; it does not change the interface theme. The preview uses the same color transformation as the generated icons.

Settings belong to the exact browser origin (scheme, hostname and port). Everyone using that address shares its identity. Another hostname or port has separate settings, even when it reaches the same Promi profile. Different URL paths on the same origin do not create separate apps. Development defaults to **Promi (Dev)**; other browser launches default to **Promi**. Settings survive application rebuilds and launcher restarts.

Saving updates the manifest, favicon, Apple icon and installed-app icon responses without rebuilding or restarting Promi. A page already open on another device may retain its previous title until reopened. Browsers and operating systems decide when existing installed names and icons change; some may ask for confirmation or require reinstalling. Saving does not install an app, change notification permission or force an installed app to update.

Use **Settings → App → Install app**, or your browser's Install App / Add to Home Screen action. Promi needs a live connection to its server; installing does not make conversations available offline. Completion notifications require per-device permission and opt-in. A fully closed or suspended app is not woken by push notifications.

App identity settings require signing into the browser host. If someone changes them while your editor is open, saving reports the conflict; choose **Reload saved settings** before trying again. If saved settings are unreadable, Promi opens with its default identity and refuses to overwrite the damaged file. Repair that file rather than repeatedly saving.
