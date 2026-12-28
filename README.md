# Heart Sync for Aurral

[![Test](https://github.com/m-a-johnson/aurral-heart-sync/actions/workflows/test.yml/badge.svg)](https://github.com/m-a-johnson/aurral-heart-sync/actions/workflows/test.yml)

An [Aurral](https://github.com/lklynet/aurral) plugin. Press the heart in Music Assistant or Navidrome, and Aurral gets the music.

| You heart | Aurral |
| --- | --- |
| A song | Downloads that song, not the album. A song from an Aurral flow is kept before the flow rotates it out |
| An album | Downloads the songs you're missing from it |
| An artist | Follows them for **new releases only** |

Music you already own is skipped, and so is everything you hearted before installing. In Music Assistant, this works for Spotify music.

**[Read the guide](docs/guide.md)** for how it works, every setting, notifications and troubleshooting.

## Before you install

- **Aurral 3.5.0 or later is required.** Tested on 3.5.2.
- Aurral needs at least one download source.
- Add your existing music to Aurral as a read-only folder (**Settings > Library > Add read-only**), so it knows what you own.
- The plugin asks for **admin access** to Aurral. [Why it needs that](docs/guide.md#access-and-privacy)
- This is an early release, and Aurral's plugin system is in beta. An Aurral update can break it.

## Install

1. In Aurral, open **Settings > Plugins > Install from link** and paste `https://github.com/m-a-johnson/aurral-heart-sync`.
2. Fill in Music Assistant, Navidrome, or both:

   | Setting | Value |
   | --- | --- |
   | Music Assistant URL | Such as `http://192.168.1.10:8095` |
   | Music Assistant token | A long-lived access token from your Music Assistant user profile |
   | Navidrome URL | Such as `http://navidrome:4533` |
   | Navidrome username and password | The account whose stars you want to follow |

3. Save, then select **Test**.
4. Turn the plugin on and leave **Dry run** on.
5. Wait for the first check, up to 15 minutes. It notes your existing hearts and acts on none of them.
6. Heart something new. The next check logs what it would do, under `plugin:heart-sync` in **Settings > System > Logs**.
7. Turn **Dry run** off when you're happy. Anything hearted during the dry run is then requested.

## Help

Check [Troubleshooting](docs/guide.md#troubleshooting) first, then [open an issue](https://github.com/m-a-johnson/aurral-heart-sync/issues). Include your Aurral version and the `plugin:heart-sync` log lines. Never post a token or password.

## License

[MIT](LICENSE)
