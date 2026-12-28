# Heart Sync for Aurral

An [Aurral](https://github.com/lklynet/aurral) plugin. Heart a song in Music Assistant or Navidrome, and Aurral downloads that song. One heart gets one song, not the album.

- **Spotify songs in Music Assistant:** Aurral downloads the song from your own download sources.
- **Aurral flow songs in Navidrome:** Aurral keeps the song before the flow rotates it out.
- **Songs you already own:** skipped, on whichever album you own them.

## Before you install

- **Aurral 3.5.0 or later is required.** Earlier versions count a temporary flow song as already owned, so it would never be kept. Tested on 3.5.2.
- Add your existing music to Aurral as a read-only folder (**Settings > Library > Add read-only**), so it knows what you own.
- Aurral needs at least one download source.
- Aurral's plugin system is in beta, so an Aurral update can break this plugin.

This plugin asks for **admin access** to Aurral, because Aurral requires it for anything that runs on a schedule. It uses that access to look up and request single songs.

## Set up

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
5. Wait for the first check, up to 15 minutes. It notes your existing hearts and downloads none of them.
6. Heart a new song. The next check logs what it would do, under `plugin:heart-sync` in **Settings > System > Logs**.
7. Turn **Dry run** off when you're happy. Songs hearted during the dry run are then requested.

## Good to know

- Aurral checks every 15 minutes. That is the shortest schedule it offers plugins.
- Hearts from before the first check are never downloaded. Neither is a song you un-heart and heart again.
- Removing a heart never deletes a file.
- Each check requests up to 25 songs. The rest wait for the next one.
- If Aurral refuses a song five times, the plugin gives up on it and says so in the log. A song Aurral accepted but can't find is in Aurral's **Activity**, and Aurral keeps retrying it.
- Anyone who can heart songs on these accounts can start downloads.
- Only Spotify songs are read from Music Assistant. Hearting a Navidrome song there also stars it in Navidrome, which is where this plugin picks it up.

To start over, remove and reinstall the plugin. Every current heart is then treated as existing.

## Development

There are no dependencies. The whole plugin is `heart-sync/index.js`.

```bash
node --test test/*.test.mjs
```
