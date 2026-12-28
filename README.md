# Heart Sync for Aurral

An [Aurral](https://github.com/lklynet/aurral) plugin. Press the heart in Music Assistant or Navidrome, and Aurral gets the music.

| You heart | Aurral |
| --- | --- |
| A song | Downloads that song, not the album. A song from an Aurral flow is kept before the flow rotates it out |
| An album | Downloads the songs you're missing from it |
| An artist | Follows them for **new releases only**. For older albums, change the artist's rules in Aurral |

Music you already own is skipped. In Music Assistant, this works for Spotify music.

## Before you install

- **Aurral 3.5.0 or later is required.** Earlier versions count a temporary flow song as already owned, so it would never be kept. Tested on 3.5.2.
- Add your existing music to Aurral as a read-only folder (**Settings > Library > Add read-only**), so it knows what you own.
- Aurral needs at least one download source.
- Aurral's plugin system is in beta, so an Aurral update can break this plugin.

This plugin asks for **admin access** to Aurral, because Aurral requires it for anything that runs on a schedule. It uses that access to look up music, request songs and albums, and follow artists.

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
5. Wait for the first check, up to 15 minutes. It notes your existing hearts and acts on none of them.
6. Heart something new. The next check logs what it would do, under `plugin:heart-sync` in **Settings > System > Logs**.
7. Turn **Dry run** off when you're happy. Anything hearted during the dry run is then requested.

## Good to know

- Aurral checks every 15 minutes. That is the shortest schedule it offers plugins.
- Hearts from before the first check are never acted on. Neither is something you un-heart and heart again.
- Removing a heart never deletes a file or unfollows an artist.
- Each check handles up to 25 songs, and up to 5 albums and artists together. The rest wait for the next one.
- An artist you already follow keeps their rules.
- Albums and artists are matched by exact name, ignoring notes like "Remastered" or "Deluxe Edition". "Taylor's Version" counts as a different album. Without a certain match, the plugin skips it and says so in the log, and you can add it in Aurral yourself.
- Turn off **Download hearted albums** or **Follow hearted artists** if you only want songs.
- If Aurral refuses a song five times, the plugin gives up on it and says so in the log. A song Aurral accepted but can't find is in Aurral's **Activity**, and Aurral keeps retrying it.
- Anyone who can heart songs on these accounts can start downloads.
- Only Spotify music is read from Music Assistant. Hearting Navidrome music there also stars it in Navidrome, which is where this plugin picks it up.

To start over, remove and reinstall the plugin. Every current heart is then treated as existing.

## Development

There are no dependencies. The whole plugin is `heart-sync/index.js`.

```bash
node --test test/*.test.mjs
```
