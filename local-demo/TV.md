# Three test channels

## iPhone on a different network

Open the [temporary setup page](https://relay-tv-tllobgne0.palemusic64.chatgpt.site/c/) and tap **Copy portal URL**. Add a separate Stalker profile in iSTB, paste the address, and use the new demo ID supplied in chat. Keep the existing provider profile unchanged. The public setup page displays the portal address and three posters. It has no registration form.

The service accepts one synthetic registration, with no username or password. It does not use or contact any other television service. This is a limited compatibility experiment. The public [iSTB listing](https://apps.apple.com/us/app/istb/id1497473331?platform=mac) describes variable provider support. The actual iPhone client has not been tested. The demo is unsuitable for protected programming. Anyone who knows the test identifier can use it, and a shared playback link can play its channel until expiry.

All app routes expire at **11:40 PM Eastern on December 27, 2026** (04:40 UTC December 28). After expiry the Worker returns HTTP 410. The Site and its version history remain in the owner's account. There is no tunnel or open Internet-facing port on the PC.

The hosted Worker contains the three original animations, a setup page and a read-only catalogue. A secret registration digest and separate media nonce are configured at the host. No provider configuration or PC dashboard files were included. The [phone build notes](phone/README.md) describe how to recreate the standalone Worker from the [readable source](phone/site.mjs), the mobile clips and the [bundle script](phone/bundle.mjs).

## Optional physical MAG254 on the same LAN

The TV menu is separate from the iPhone service. It uses Infomir's [native player API](https://wiki.infomir.eu/pub/doc/apinew/gSTB.html) for a custom local HTML portal. It does not prompt for a device identity. The default demo uses loopback only.

1. Stop the current local demo before switching modes. Leave the separate browser prototype alone.
2. The server defaults to [mag-config.example.json](mag-config.example.json). For local changes copy it to `local-demo/mag-config.json` and edit that ignored copy. It selects the Ethernet adapter and port 8796. By default any device on the same private subnet that Windows permits can view the demos while this mode runs. To restrict it to a single box, set the box field to its LAN IPv4 address as a JSON string. Use this only on a trusted network.
3. From the project root, run `node local-demo/server.mjs --mag`. The terminal and [PC dashboard](http://127.0.0.1:8794/) show the current portal URL. A DHCP address can change. Keep the PC awake. The activity counter excludes requests from the PC itself.
4. Following [Infomir's instructions](https://wiki.infomir.eu/eng/set-top-box/stb-linux-webkit/embedded-portal/external-portal-loading), open **System settings → Servers → Portals**. Use an unused slot, enter the printed address, save, restart the portal and choose the demo. Operator firmware can restrict these settings.
5. Select a channel with the arrows and OK. Keys 1–3 tune directly. Back returns to the menu. Stop the PC demo with Ctrl+C.

## Verification

The hosted catalogue and all three hosted streams were tested over HTTPS. Each decoded for 14 seconds at 24 fps without a dropped frame. The three local 720p streams each decoded for 16 seconds through the PC’s LAN address. Real cross-device playback is unconfirmed. The clips have silent audio.

From the repository root, run `node --test local-demo/test/*.test.mjs` to verify the catalogue, media timing, forwarding, synthetic enrollment and simulated expiry. Run `node local-demo/test/mag-viewer.mjs` to verify browser playback, looping, layout and simulated MAG controls. The simulation cannot prove physical box or iSTB compatibility.
