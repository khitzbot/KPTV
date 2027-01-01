# KPTV browser API for the verified gateway

Serve the UI and `/api/v1/me/` on the same origin. The gateway resolves the authorised device and its current rights on **every** request. The browser never chooses a profile, plan or device. The optional display label `profile` carries no authority. Keep the demo routes isolated from this integration.

## Checklist for the gateway maintainer

- [ ] Map the six operations below to the existing verified device context. Respond with JSON and HTTP 200 on success. Use `Content-Type: application/json` for request bodies and `Cache-Control: private, no-store` for API responses.
- [ ] Filter the catalogue, EPG, artwork, series and saved items before returning them. Keep preferences, history, ad counts and conflict responses scoped to the verified binding. Check current rights again on every play request.
- [ ] Return 401 for lost authentication or 403 for a blocked box. Either ends the UI session. Use 404 for an unavailable title, 400 for invalid input and 503 for temporary service failure. Send a brief body such as `{"error":"Unavailable item"}`. Never redirect API errors to an HTML login page.
- [ ] With two authorised test devices, confirm that favourites, resume positions and channel access remain independent. Revoke one device and verify the other remains usable.

## Required routes

All paths below follow `/api/v1/me/`. The TV loads its initial catalogue from one bootstrap response. Separate browsing or pagination routes are optional for this client.

| Method and path | Request | HTTP 200 response |
|---|---|---|
| `GET bootstrap` | No body | Complete object below |
| `GET epg` | No body | The `epg` object alone, covering the current and upcoming programmes |
| `PATCH state` | `{"revision":0,"patch":{"fav":["ch-wild"]}}` | The complete updated `viewerState` object, with revision incremented |
| `POST playback` | `{"kind":"live","key":"ch-wild","format":"hls"}` | `{"url":"/play/example.m3u8","format":"hls","loop":false}` |
| `GET ads` | No body | The `ads` object alone |
| `POST ads` | `{"slot":"home","campaign":"offer-1","event":"view"}` | Updated `ads` object with an additional boolean `accepted` |

## Example bootstrap

Illustrative timestamps and asset paths only. Substitute the current guide window and accessible artwork URLs. Send all collections as arrays, including empty ones.

```json
{
  "profile": "Living room",
  "catalogue": {
    "channels": [
      {
        "id": 0, "key": "ch-wild", "number": 101, "name": "WILD EARTH",
        "genre": "Nature", "categoryIds": ["nature"], "img": "/art/wild.jpg",
        "title": "Frozen Peaks", "next": "Ocean Giants", "desc": "Snow leopards in winter."
      }
    ],
    "movies": [
      {
        "id": 0, "key": "film-crossing", "title": "The Crossing", "genre": "Adventure",
        "categoryIds": ["adventure"], "year": 2025, "duration": "1 h 54 min",
        "desc": "A courier crosses the desert.", "poster": "/art/poster.jpg",
        "art": "/art/landscape.jpg", "imdb": 8.2, "rt": 94
      }
    ],
    "categories": {
      "live": [{"id":"nature","name":"Nature"}],
      "vod": [{"id":"adventure","name":"Adventure"}]
    }
  },
  "series": [],
  "epg": {
    "from": 1800000000000, "to": 1800007200000, "delayed": false,
    "events": [
      {"key":"ch-wild","start":1800000000000,"end":1800003600000,"title":"Frozen Peaks","description":"Snow leopards in winter."},
      {"key":"ch-wild","start":1800003600000,"end":1800007200000,"title":"Ocean Giants","description":"A whale migration."}
    ]
  },
  "viewerState": {"revision":0,"state":{}},
  "ads": {
    "slots": {"home":null,"pause":null},
    "stats": {"date":"2027-01-15","views":0,"opens":0,"campaigns":{}}
  }
}
```

- **Keys and order.** Use stable, unique, prefixed string keys for content. For each of the channel and movie arrays, assign `id` equal to its zero-based index after filtering. Display channel `number` separately. Match each category ID to the corresponding category list. Omit unavailable ratings or use null. IMDb uses a ten-point scale and Rotten Tomatoes uses a percentage.
- **Guide.** Use Unix milliseconds, with start inclusive and end exclusive. Each event key matches its channel. For a temporary listings outage, bootstrap can return `events: []` with `delayed: true` while entitled media remains available.
- **Series.** Insert objects like the following in `series`. Include only seasons with playable episodes and series with at least one such season.

```json
{
  "key":"show-trails","title":"Trails","genre":"Travel","desc":"Walking holidays.",
  "poster":"/art/trails.jpg","art":"/art/trails-wide.jpg",
  "seasons":[{
    "key":"season-trails-1","number":1,"title":"Coast",
    "episodes":[{
      "key":"ep-trails-1-1","number":1,"title":"Cliffs","desc":"A coastal path.",
      "art":"/art/cliffs.jpg","duration":"24 min","durationSeconds":1440
    }]
  }]
}
```

## Writes and playback

**State.** Compare the submitted revision and write atomically. On a stale revision return HTTP 409 with the latest complete `{"revision":1,"state":{"fav":["ch-wild"]}}` snapshot for this binding so the UI can merge and retry. A successful patch also returns a complete snapshot. Validate references against current rights.

| Patch field | Meaning |
|---|---|
| `fav`, `recent`, `saved` | Replace ordered lists of unique channel, channel and movie keys respectively. Reference limits are 1,000, 10 and 1,000. |
| `liveGroup`, `vodGroup` | Selected category ID or null |
| `progress` | Merge movie or episode keys mapped to fractions in [0,1]. Zero deletes a position. |
| `prefs` | Merge booleans `artwork`, `autoplay`, `clock24`, `muted`, `large`, `offers` and string `start` (`home` or `live`). |

**Media.** The client requests `live` in HLS or MP4, and `vod` or `episode` in MP4. Return a fresh authorised player URL for the requested item and format. Keep provider credentials out of the response. The media service must enforce access during delivery.

**Offers.** Use null slots as shown when disabled. A populated slot contains `id`, `brand`, `headline` and `body` strings. Accept only eligible campaign IDs, slots `home` or `pause`, and events `view` or `open`. Keep the same response shape when the viewer opts out.
