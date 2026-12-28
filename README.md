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
   | Apprise notification URL | Optional. Such as `http://apprise:8000/notify/your-key` |

3. Save, then select **Test**.
4. Turn the plugin on and leave **Dry run** on.
5. Wait for the first check, up to 15 minutes. It notes your existing hearts and acts on none of them.
6. Heart something new. The next check logs what it would do, under `plugin:heart-sync` in **Settings > System > Logs**.
7. Turn **Dry run** off when you're happy. Anything hearted during the dry run is then requested.

## When a heart can't be handled

Sometimes there is no certain match for an album or artist, or Aurral keeps refusing something. The plugin tells you in two places:

- **A file**, `plugin-data/heart-sync/needs-attention.txt` in Aurral's data folder. It is rewritten at every check and lists everything still open.
- **A notification**, if you add an Apprise URL. You get one message per check with anything new, and each heart is mentioned once.

Add the music in Aurral yourself. To clear an entry from the file, remove its heart. You can add the heart back after the next check.

You also get one notification if checks keep failing for about an hour, such as when a token has expired.

The notification URL is for an [Apprise API](https://github.com/caronc/apprise-api) server with a saved configuration. Apprise can pass messages on to Home Assistant, email, phones and many other services. The destinations must have no tag, because the plugin doesn't send one.

## Good to know

- The plugin checks every 15 minutes, which is the shortest schedule Aurral offers plugins. **Check for new hearts** can make it as slow as once a day. After a problem, it tries again within 15 minutes whatever you chose.
- Hearts from before the first check are never acted on. Neither is something you un-heart and heart again.
- Removing a heart never deletes a file or unfollows an artist.
- Each check handles up to 25 songs, and up to 5 albums and artists together. The rest wait for the next one.
- An artist you already follow keeps their rules.
- Albums and artists are matched by exact name, ignoring notes like "Remastered" or "Deluxe Edition". "Taylor's Version" counts as a different album. Without a certain match, the plugin skips it and tells you.
- Turn off **Download hearted albums** or **Follow hearted artists** if you only want songs.
- If Aurral refuses a song five times, the plugin gives up on it and tells you. A song Aurral accepted but can't find is in Aurral's **Activity**, and Aurral keeps retrying it.
- Anyone who can heart songs on these accounts can start downloads.
- Only Spotify music is read from Music Assistant. Hearting Navidrome music there also stars it in Navidrome, which is where this plugin picks it up.

To start over, remove and reinstall the plugin. Every current heart is then treated as existing.

## Development

There are no dependencies. The whole plugin is `heart-sync/index.js`.

```bash
node --test test/*.test.mjs
```
