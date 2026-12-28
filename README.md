# Curve Fever Classic – Achtung, die Kurve! in HTML5

**▶ Play now: https://curve.eliasf.se/**

A faithful, open-source remake of the **Curve Fever 1** Flash game (2010), itself a remake of the
1995 DOS classic **Achtung, die Kurve!** (Zatacka). Up to 6 players steer their curves on one
keyboard, or two online. Avoid the walls and every line, slip through the holes, and outlive everyone else.
It runs in any modern browser, with no Flash, plugins or downloads.

![Curve Fever gameplay](img/screenshot.png)

## How to play

1. Click a player's name (or press 1–6) and press the keys for left and right.
2. Add at least two players, or click **CPU** to add computer opponents.
3. Pick **Arcade** (with powerups) or **Classic** (no powerups).
4. Press **Space** to play. Space also starts each round and pauses; **Esc** goes back to the menu.

Each time a curve crashes, everyone still alive gets a point. The goal is 10 points per
opponent, and you have to win by 2.

### Online

- **Play a stranger** finds somebody with one click: no account, name or chat. If nobody turns up
  within a few seconds you play the computer (labelled as such) until somebody does.
- **Play a friend** gives you a link. Whoever opens it lands straight in the game, in the mode
  (Arcade or Classic) you had selected.

Steer with ← → or A D, or hold the left or right side of a touch screen. On a phone held upright
the menu and the field fill the screen, and the whole screen steers. A match goes to 5 points,
and you still have to win by 2. When the server can't be reached the game says so, and everything
else works as usual.

## Faithful to the original

The rules and numbers come from the original game's code: speed (90 px/s), turning radius
(35 px), line width, how often holes appear and how long they are, the 15 powerups with their
spawn rates and durations, scoring with the 2-point lead, and the computer player's look-ahead AI.

## Improvements

- Smooth 100 Hz simulation instead of 25 fps, with the same speeds and turning circle
- Computer players can take any seat, alongside humans
- Players, keys and settings are remembered
- Online play against a stranger or a friend, between phones and computers
- Fullscreen (F), touch controls, a layout for phones held upright, offline play (PWA)
- No ads, and no clashing key assignments
- Music and sound effects are synthesised in the browser

## Development

The site is plain HTML, CSS and JavaScript modules, with no build step. The server serves it and
runs online play (needs [Bun](https://bun.sh)):

```sh
bun server/index.js
# open http://localhost:8787, in two windows to play yourself online
bun test server
```

Any static web server works too, without online play.

The game is drawn on the original 904×768 stage, scaled to fit. Only a phone held upright has a
layout of its own: the last part of `css/style.css`, with the same condition as `UPRIGHT` in
`js/config.js`.

| File | What it does |
| --- | --- |
| `js/config.js` | Constants from the original: physics, players, powerups |
| `js/engine.js` | Simulation, collision grid, powerups, computer AI |
| `js/render.js` | Canvas rendering |
| `js/audio.js` | Synthesised sound effects and music |
| `js/main.js` | Menu, key binding, rounds and input |
| `js/online.js` | Online play in the browser: finding someone, the match, reconnecting |
| `js/netcode.js` | Messages, clock and prediction, shared with the server |
| `server/` | The server: the site, matchmaking, rooms and the real simulation |

### Online play

The server runs the only simulation that counts, using `js/engine.js`. Browsers send key presses
and get the lines, crashes and scores back 25 times a second. To feel immediate, each browser runs
slightly ahead of the server, so a key press arrives just in time for the tick it was meant for, and
fills the gap by running the same engine on from the last confirmed state.

Running the game in both browsers and only exchanging keys would not work: `Math.sin` and friends
differ in the last digit between browser engines, and in a test 78 of 400 seeded games ended
in a slightly different state in Safari's engine than in Chrome's.

### Hosting it

Run `docker compose -f server/compose.yaml up -d --build` behind a reverse proxy that has a
certificate, passes WebSockets and the `Host` header on, and preferably compresses. It must set
`X-Forwarded-For`, or every player counts as one address.

`CNAME` is only there to make GitHub Pages forward the old address,
`eliasfloreteng.github.io/curve-fever`, to the site.

To keep the site somewhere else, set `ONLINE_SERVER` in `js/config.js` to the server's address and
`ALLOWED_ORIGINS` on the server to the site's.

The server keeps everything in memory and stores nothing. By default it takes 200 connections and
24 matches at a time (10 connections per address), which needs about 150 MB. The limits are set in
`server/compose.yaml`. Everyone beyond that plays the computer until there is room. A restart ends
running matches. `/health` shows how many are playing.

## Credits

Inspired by the archived Flash original in [gameyoga/Curve-Fever-1](https://github.com/gameyoga/Curve-Fever-1).
The original Curve Fever was developed by Geert. This is an unofficial fan project, not affiliated
with Curve Fever or [Curve Fever Pro](https://curvefever.pro). All code is new; no original assets are included.

## License

[MIT](LICENSE)
