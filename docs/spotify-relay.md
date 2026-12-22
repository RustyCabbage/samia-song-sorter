# Spotify relay

Spotify links in "Your Own List" need a small Cloudflare Worker, `relay/spotify-relay.js`, because a web page may not read Spotify's tracklist page. Apple Music and Deezer links do not use it. Until it is set up, the page says Spotify links are not set up.

## What it does

- Takes `?type=album|playlist&id=<22 characters>`, fetches `https://open.spotify.com/embed/<type>/<id>` and returns the list name and song names as JSON. It fetches nothing else.
- Answers pages from `https://rustycabbage.github.io` and from localhost. Other web pages get a 403. This limits browsers only; a script can send any origin.
- Needs no key or account at Spotify, and stores nothing.
- The embed page is not a documented API and lists at most 100 songs of a playlist. If Spotify changes it, the relay answers 502 and the page asks for pasted names.

## Setup (once)

1. Sign in at <https://dash.cloudflare.com>. The free Workers plan is enough to start with.
2. Open **Workers & Pages**, choose **Create**, then the **Hello World** Worker. Name it `song-sorter-relay` and **Deploy**.
3. Choose **Edit code**, replace everything with the contents of `relay/spotify-relay.js`, and **Deploy**.
4. Copy the Worker's address (`https://song-sorter-relay.<account>.workers.dev`) into `SPOTIFY_RELAY` in `LinkImport.js`, commit and push. Or send the address to a Claude thread.
5. Try a Spotify album link on the site.

A change to `relay/spotify-relay.js` reaches the Worker only when step 3 is repeated.
