# Heart Sync guide

- [How it works](#how-it-works)
- [What happens to each heart](#what-happens-to-each-heart)
- [How albums and artists are matched](#how-albums-and-artists-are-matched)
- [Settings](#settings)
- [When a heart can't be handled](#when-a-heart-cant-be-handled)
- [Updating, starting over and removing](#updating-starting-over-and-removing)
- [Access and privacy](#access-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## How it works

```mermaid
flowchart LR
  MA[Music Assistant<br>Spotify hearts] --> HS[Heart Sync]
  ND[Navidrome<br>stars] --> HS
  HS --> Q{New since<br>last check?}
  Q -- no --> X[Nothing happens]
  Q -- yes --> M{Owned or<br>followed already?}
  M -- yes --> X
  M -- no --> A[Aurral downloads<br>or follows]
```

Aurral starts the plugin every 15 minutes. Each check does the following:

1. It reads your hearts from Music Assistant and Navidrome.
2. It compares them with its record of the hearts it has already handled.
3. For each new one, it asks Aurral whether you already have it, then requests the download or follows the artist.
4. It records the result, so each heart is handled once.

Aurral does the searching, downloading, tagging and filing, with the download sources and quality rules you set there.

**The first check is different.** It only notes the hearts you already have, so installing the plugin never downloads your whole back catalogue. The same goes for each new service you connect, and for albums or artists the first time you turn them on.

**Music Assistant and Navidrome together.** Only Spotify music is read from Music Assistant. Hearting Navidrome music in Music Assistant also stars it in Navidrome, which is where the plugin picks it up. That keeps one heart from being handled twice.

## What happens to each heart

| Heart | What the plugin does |
| --- | --- |
| Song you don't have | Requests that one song |
| Song you own, on any album | Skips it |
| Song that is only in an Aurral flow | Requests it, and Aurral keeps the copy it already has |
| Album | Requests the album. Aurral downloads only the songs you're missing |
| Artist | Follows them with the back catalogue off and new releases on. Other rules come from your Aurral defaults |
| Artist you already follow | Leaves their rules alone |

To get an artist's older albums too, change their rules in Aurral.

Removing a heart never deletes a file or unfollows an artist. Something you un-heart and heart again is not handled a second time.

Each check handles up to 25 songs, and up to 5 albums and artists together. The rest wait for the next check. This stops one bad answer from a server turning into hundreds of downloads.

## How albums and artists are matched

A Spotify album has no exact counterpart in Aurral's catalogue, so the plugin looks for the artist by name, then the album title among their releases.

- Capital letters, accents and punctuation don't matter.
- Edition notes such as "Remastered" or "Deluxe Edition" are ignored.
- "Taylor's Version" counts as a different album.
- A full album is preferred over an EP or single with the same name.
- If several artists share a name, the one who made the album is used. If that doesn't settle it, the Spotify link is.

**Without a certain match, the plugin does nothing and tells you.** It would rather skip an album than download the wrong one.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Dry run | On | Logs what would happen and requests nothing |
| Check for new hearts | Every 15 minutes | Can be as slow as once a day. Aurral doesn't run plugins more often than every 15 minutes |
| Download hearted albums | On | Turn off to ignore hearted albums |
| Follow hearted artists | On | Turn off to ignore hearted artists |
| Music Assistant URL | Empty | Leave empty to skip Music Assistant |
| Music Assistant token | Empty | A long-lived access token from your Music Assistant user profile |
| Navidrome URL | Empty | Leave empty to skip Navidrome |
| Navidrome username and password | Empty | The account whose stars are followed |
| Apprise notification URL | Empty | Such as `http://apprise:8000/notify/your-key`. Leave empty for no notifications |

After a problem, or when hearts are left over, the plugin carries on within 15 minutes whatever interval you chose.

## When a heart can't be handled

This happens when there is no certain match for an album or artist, or when Aurral refuses the same heart five times. The plugin tells you in two places.

**A file.** `plugin-data/heart-sync/needs-attention.txt` in Aurral's data folder lists everything still open. It is rewritten at every check.

**A notification.** This needs an [Apprise API](https://github.com/caronc/apprise-api) server with a saved configuration. Apprise can pass messages on to Home Assistant, email, phones and many other services.

- You get one message per check with anything new, and each heart is mentioned once.
- You also get one message if checks keep failing for about an hour, such as when a token has expired.
- The destination in Apprise must have no tag, because the plugin doesn't send one.
- **Test** sends a test notification.

Add the music in Aurral yourself. To clear an entry from the file, remove its heart. You can add the heart back after the next check.

A song that Aurral accepted but can't find is not listed here. It is in Aurral's **Activity**, and Aurral keeps retrying it.

## Updating, starting over and removing

- **Update:** Aurral looks for new versions once a day and shows them in **Settings > Plugins**. To get one sooner, select **Update** in the plugin's settings. Settings and history are kept.
- **Start over:** remove the plugin and install it again. Every current heart is then treated as existing.
- **Remove:** this deletes the plugin, its settings and its history. Music and followed artists stay in Aurral.

## Access and privacy

- **Admin access:** Aurral requires it for a plugin that calls Aurral on a schedule. Heart Sync uses it to look up music, request songs and albums, and follow artists.
- **Connections:** the plugin contacts only Aurral and the servers you enter in its settings. It has no analytics.
- **Music Assistant and Navidrome are only read.** The plugin never changes a heart.
- **Saved data:** `plugin-data/heart-sync` holds the names of your hearted music and what happened to each heart. Your token and passwords are in Aurral's own encrypted settings.
- **Who can start downloads:** anyone who can add hearts on the accounts you connect.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Nothing happens after you heart something | Check that **Dry run** is off, and wait for the next check. Look for `plugin:heart-sync` in **Settings > System > Logs** |
| An old heart isn't downloaded | It was there before the first check. Request it in Aurral instead |
| `Music Assistant rejected the token` | Create a new long-lived token and paste it in |
| `Couldn't reach Music Assistant` or `Navidrome` | The URL must work from inside Aurral's container. `localhost` there means Aurral itself |
| `Navidrome said: Wrong username or password` | Use the Navidrome login itself, not one from a single sign-on page |
| `Aurral refused the request` | Turn on **Admin access** for the plugin |
| `Apprise has nothing saved under that key` | The last part of the URL must match the key you saved in Apprise |
| `Apprise couldn't deliver the notification` | Check the destination in Apprise, including that it has no tag |
| `state.json is damaged` | Fix it, or delete it to start over. Current hearts are then treated as existing |
| `Internal server error` when installing or updating, with `EACCES: permission denied` in the log | The plugin was copied in by hand, so Aurral can't replace the files. See below |

**Fixing `EACCES`.** Delete the copied files as root, then use **Install from link** again. Settings and history are kept. If your container isn't called `aurral`, change the name:

```bash
docker exec -u 0 aurral rm -r /config/plugins/heart-sync /config/plugins/heart-sync.previous
```

If it says one of the folders doesn't exist, that's fine.

## Development

There are no dependencies. The whole plugin is `heart-sync/index.js`, and its settings are in `heart-sync/manifest.json`.

```bash
node --test test/*.test.mjs
```

The tests run the plugin against small stand-ins for Aurral, Music Assistant, Navidrome and Apprise. GitHub runs them on every push.

Aurral installs from the `main` branch, or from the latest release if there is one. It offers an update when `version` in `manifest.json` changes.
