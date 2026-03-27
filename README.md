# Intervibe

Intervibe is a lightweight web app for building interval-based indoor running or spinning classes and pairing each interval with a Spotify track suggestion that matches workout intensity.

## Setup

1. Copy `.env.example` to `.env` and fill in the Spotify credentials you want the app to use.
2. In the Spotify developer dashboard, add `http://127.0.0.1:3000/api/spotify/callback` as an allowed redirect URI.
3. Start the app:

```bash
npm start
```

4. Open `http://127.0.0.1:3000`, sign in with a Spotify Premium account, connect the browser player or choose another Spotify device, then start the workout.
5. Optionally choose one of the coach's Spotify playlists from the right rail to assign its first tracks to the workout intervals in order.

## Notes

- Spotify calls run server-side so the client secret is not exposed in the browser.
- Track suggestions use Spotify search plus an intensity-aware keyword/genre heuristic that works with current Web API restrictions.
- Full playback now uses Spotify user auth plus Premium playback support through the Web Playback SDK or another Spotify Connect device.
- Interval switching uses an approximate fade-out/fade-in transition. Spotify’s official APIs do not expose a true overlapping crossfade control for arbitrary web playback.
- Playlist assignment reads the coach's Spotify library and maps the selected playlist's first tracks onto the workout intervals from top to bottom.
