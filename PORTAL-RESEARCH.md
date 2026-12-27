# Using a MAG portal from more than one device

## What the proposed server would do

The term is **reverse proxy**. The box would be configured with a local portal address, and the local server would talk to the operator and return the response to that same box. The request also calls for a second function, making every connecting box appear to have the identity of one registered box.

Those functions have different consequences. The first changes where the client connects. The second changes which device the service believes it has authorized. In a MAC-based deployment, that identity can determine access to the subscription. The [legacy Ministra user guide](https://wiki.infomir.eu/eng/ministra-tv-platform/administrative-panel/users/how-to-add-or-edit-user-information) describes a choice between operator-managed login credentials and access tied to a registered MAC. It also associates channels and tariff plans with users.

**Scope of this review.** I evaluated public product documentation and the desktop player's published source structure. I did not contact the supplied host, use the supplied identifier, install the executable or implement device substitution. No private connection details are reproduced here. The operator's middleware version, account settings and supported clients remain unknown.

## Why the portal and the video are different

An Infomir [external portal](https://wiki.infomir.eu/eng/set-top-box/stb-linux-webkit/embedded-portal/external-portal-loading) is the operator's web application for the set-top box. The embedded portal is the box's built-in interface. The external application can depend on capabilities of a particular box or its firmware. Loading its address in a desktop browser alone does not establish browser playback.

| Component | Role | Practical consequence |
| --- | --- | --- |
| Client | Displays the interface and requests channels or on-demand programs | A MAG box, an emulator and a browser may support different features. |
| Middleware | Associates users and devices with packages and returns playback information | The operator controls the registered devices and available channels. |
| Streaming server | Delivers the selected video to the player | The video can come from a different host. A portal page loading successfully proves little about video playback. |
| Media player | Decodes the selected format and renders audio and video | Codec support and content protection still apply. |

In [Ministra Pro's published architecture](https://docs.ministra.pro/docs/about/architecture/), selecting content prompts the backend to pick an appropriate stream. The player receives a potentially protected address, then requests video from the streaming server. This describes the vendor's current product. It does not establish how a particular legacy operator has deployed its servers.

For HLS, a master playlist can refer to several quality levels. A media playlist names successive short media segments. The player keeps requesting updated lists for live programming. A channel catalogue in M3U format is a different kind of list. Neither a portal URL nor a box registration is itself one of these playlists. See [RFC 8216, sections 3 and 4](https://www.rfc-editor.org/rfc/rfc8216.html#section-3).

## What the named players demonstrate

- [iSTB's App Store description](https://apps.apple.com/us/app/istb/id1497473331?platform=mac) lists MAC-based Stalker services, Xtream Codes and M3U as distinct inputs. Its developer warns that provider compatibility varies.
- [StbEmu](https://docs.stbemu.com/) supplies a set-top-box environment on Android that can run portals designed for particular Infomir models. That explains why the portal may work in that app even when a desktop browser cannot display it properly.
- [MY-1 v4.0 for Windows](https://github.com/Cyogenus/IPTV-MAC-STALKER-PLAYER-BY-MY-1/tree/v4.0) is a desktop client. The tagged [GUI module](https://github.com/Cyogenus/IPTV-MAC-STALKER-PLAYER-BY-MY-1/blob/v4.0/STALKER%20PLAYER.py#L642-L681) constructs tabs, channel lists and a progress bar. Worker threads handle background requests. The [search view](https://github.com/Cyogenus/IPTV-MAC-STALKER-PLAYER-BY-MY-1/blob/v4.0/STALKER%20PLAYER.py#L1258-L1300) filters results. The [playback function](https://github.com/Cyogenus/IPTV-MAC-STALKER-PLAYER-BY-MY-1/blob/v4.0/STALKER%20PLAYER.py#L2205-L2235) launches a separate player process. The [README](https://github.com/Cyogenus/IPTV-MAC-STALKER-PLAYER-BY-MY-1/blob/v4.0/README.md) describes VLC and SMPlayer. I found no documented listener that a physical MAG could use as its own portal.

The [v4.0 release notes](https://github.com/Cyogenus/IPTV-MAC-STALKER-PLAYER-BY-MY-1/releases/tag/v4.0) advertise provider-dependent live program information and movie and series tooltips. [GitHub's release record](https://api.github.com/repos/Cyogenus/IPTV-MAC-STALKER-PLAYER-BY-MY-1/releases/tags/v4.0) lists one Windows executable published on 19 August 2025, 133,703,004 bytes. The publisher's recorded SHA-256 is `ac0f2525b0d498069ed5ec8c4c09bcaee597a8c42ed155a250c06c86d1613875`. I did not independently hash the EXE or verify that it was built from the published source.

## How to get browser and box access

| Goal | Supported route | What to confirm |
| --- | --- | --- |
| Replace a box | Have the operator move the existing registration to the new box | Whether the old box must be retired and which model is supported |
| Keep multiple boxes enrolled | Have the operator register each device under its own identity | Whether the service uses separate legacy accounts or a household subscription |
| Watch on a computer | Request the operator's official web player address and login | Whether the operator has enabled it and whether a player license is required |
| Use a local player with an authorized feed | Obtain an approved M3U catalogue or direct HLS link | Whether the provider permits use with this player and on which devices |

**One subscription versus simultaneous viewing.** The vendor's [migration guide](https://docs.ministra.pro/docs/ministrapro/migrate-from-legacy/) describes single-device legacy accounts and a household model in newer deployments. In [Ministra Pro](https://docs.ministra.pro/docs/subscriber-accounts/), one household can have several devices. The [tariff settings](https://docs.ministra.pro/docs/service-packages/new-tariff/) distinguish the number of enrolled devices from the number that can play at once. For alternating between two rooms, ask about two registered devices with one simultaneous stream.

**Browser support.** Infomir describes [legacy Web Player installation](https://wiki.infomir.eu/eng/ministra-players/ministra-web-player/installation-and-setup/how-to-install-ministra-web-player) for Ministra TV 5.6 and later, with a stability warning. Its [browser sign-in guide](https://wiki.infomir.eu/eng/ministra-players/ministra-web-player/installation-and-setup/how-to-sgn-in-your-account) describes a login and password and a manually or automatically issued license key. The [Pro application directory](https://docs.ministra.pro/docs/about/apps/) lists a Web Player available on request. None of these documents confirms that this operator has enabled browser access.

**Playlist support.** With a separately authorized feed, [Infomir's embedded IPTV menu](https://wiki.infomir.eu/eng/set-top-box/stb-linux-webkit/embedded-portal/iptv-channels-menu/playlist-contents-loading-in-stb-writing-to-usb-drive) can import a UTF-8 M3U on supported Linux/WebKit models. It does not reproduce the operator's menus, account management, catch-up service or programme guide. For a browser, [hls.js](https://github.com/video-dev/hls.js#compatibility) uses Media Source Extensions where supported, and some browsers have native HLS support. [Infomir's stream guidance](https://docs.ministra.pro/docs/content/iptv-channels/creating-iptv-channels/) recommends H.264 video and AAC audio for broad compatibility.

## A request to send to the operator

> My registered MAG works. I'd like to use a second MAG and a browser with my subscription. Can you register each box under its own identity and enable the official Web Player? Please confirm the device limit, the simultaneous stream limit, and whether you offer an approved playlist for a personal player.

If only one box will be used at a time, say so. For a replacement, ask for a registration transfer instead. Keep account details in the operator's private support channel.

## Verification after provisioning

1. Start the existing registered box and confirm the channel list and playback.
2. Check that the operator recognizes the added box as a distinct device. Test one permitted channel on it.
3. Sign in to the operator-provided browser link and test video and audio. Check that the available channels match the package.
4. Test simultaneous playback only if included in the plan. Otherwise stop the first stream before starting the next.
5. Verify that signing out or removing one device leaves the other registrations intact.
