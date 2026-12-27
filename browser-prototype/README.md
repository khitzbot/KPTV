# Relay TV

This local Windows prototype plays authorized HLS streams. It contains no Stalker login or MAG identity substitution. The provider controls whether browser playback is available.

## Start and stop

Use Node 24. Run `npm.cmd ci --ignore-scripts` in this folder, then `npm.cmd start`. The Windows launcher `Start Relay.cmd` in the parent folder can also install the dependencies and start the player. Open [the player](http://127.0.0.1:8793/). Press Ctrl+C in the terminal that started it to stop. Choose a different port by setting the `RELAY_PORT` environment variable before starting.

## Use the player

1. **My provider** optionally displays a saved homepage. To configure it locally, create `private/provider.json` with a single `homepage` property such as `https://tv.example.com/` and restart the server. Choosing **Open provider homepage** opens the address in a separate tab. Avoid sending passwords or other credentials on an insecure page. A box-oriented portal might be blank or incompatible in a browser.
2. If your provider supplies a dedicated **HTTPS web player** link, use the field below the homepage. Sign in directly on the provider’s site. Both buttons are shortcuts. No operator sessions or channel lists are transferred into Relay.
3. **Add playlist** accepts one local UTF-8 M3U catalogue with absolute HTTPS entries, a public HTTPS catalogue link, or a public HTTPS link to a single unencrypted HLS stream. Use sources the operator permits for this purpose. Import replaces the previous list and starts its first channel. You can remove the import or restart the server to forget it.
4. **Sources → MAG input** optionally previews unprotected HDMI from a compatible USB capture card attached to this PC. Only use it where authorized. Browsers can briefly open the default camera or microphone when you ask to list inputs. Choose the card from the device list. Disconnect stops preview. See [MDN media device permission behavior](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/enumerateDevices) and [HDCP restrictions](https://help.elgato.com/hc/en-us/articles/360040482032-HDCP-and-Elgato-Capture-devices).
5. **Sources → MAG output** is optional for approved playlists. Select the PC’s private IPv4 address and enter one box’s private IPv4 address on the same subnet. Start sharing, then follow the instructions for the [embedded IPTV list menu](https://wiki.infomir.eu/eng/set-top-box/stb-linux-webkit/embedded-portal/iptv-channels-menu/playlist-contents-loading-in-stb-writing-to-usb-drive). Only the demo clips and imported HLS channels appear. This is an M3U import URL. Leave the box’s external portal setting alone.

Only enable sharing on a trusted private network. The extra HTTP listener uses a temporary private URL and checks the source IP. The link is sensitive and IP addresses can change. The service has no Internet-facing mode. Stop sharing before changing the import. Restarting invalidates the link. The browser interface listens only on this PC.

The default landscape clips are original 10-second loops with silent audio. The optional [renderer](tools/render_demo.py) uses Python, NumPy, OpenCV and FFmpeg. The clips are already included. Space toggles playback, M toggles mute, F switches fullscreen, the arrow keys change channels, and / focuses search when the player has focus.

## Limits and checks

- Imported links stay in process memory. Local browser storage keeps favorite IDs. Imported channel IDs change on reimport. Keep the ignored `private` directory out of shared copies. Removing `private/provider.json` and restarting removes the homepage shortcut.
- The local catalogue reader accepts up to 2 MiB and 2,000 distinct channels. Network fetches require public HTTPS port 443. Standard clear HLS variants, media lists and segments are supported. Unknown tags, DRM, encrypted playlists, low-latency HLS, raw transport stream inputs and URLs needing custom authentication are outside this prototype. It does not transcode or renew expired links. A catalogue can import before all individual channels are known to play.
- Run `npm.cmd test` for 16 server and parser tests. Run `npm.cmd run test:browser` with Chrome installed for 8 browser tests. These tests use synthetic destinations, local video and a fake camera. Physical boxes, capture hardware, operator access and LAN playback remain unverified.
