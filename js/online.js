// Online play in the browser: finding someone, the match itself, and practice
// against the computer while nobody is there. The netcode is in netcode.js.
import { PLAYERS, TPS, ROUND_DELAY, ONLINE_SERVER, ONLINE_GOAL, ONLINE_WAIT } from './config.js';
import { Game, Curve, Grid, LEFT, RIGHT, STRAIGHT } from './engine.js';
import { NetGame, Clock, PROTOCOL } from './netcode.js';
import { Renderer } from './render.js';
import * as audio from './audio.js';

const COLOR_NAMES = ['Red', 'Green', 'Pink', 'Cyan', 'Orange', 'Grey'];
const CONNECT_TIMEOUT = 6000;
const COME_BACK = 9000; // ms to get back into a match; the server waits 10 s
const FINISH_ROUND = 8000; // ms the computer's round may go on when a person is there
const UNAVAILABLE = 'Online play isn’t available right now';

const $ = (sel) => document.querySelector(sel);

// For trying it out: http://localhost:8000/?server=ws://localhost:8787
const TRIAL = /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)
  && new URLSearchParams(window.location.search).get('server');
const SERVER = TRIAL || ONLINE_SERVER;

// Identifies this tab, to get its seat back after a reload or a lost connection.
let tabKey = null;
function ownKey() {
  if (tabKey) return tabKey;
  try {
    tabKey = sessionStorage.getItem('curvefever.key');
  } catch { /* storage disabled */ }
  if (!/^[0-9a-f]{32}$/.test(tabKey || '')) {
    tabKey = [...crypto.getRandomValues(new Uint8Array(16))]
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    try {
      sessionStorage.setItem('curvefever.key', tabKey);
    } catch { /* storage disabled */ }
  }
  return tabKey;
}

const linkFor = (code) => (
  `${window.location.href.split(/[?#]/)[0]}${TRIAL ? window.location.search : ''}#play=${code}`);

export function codeInAddress() {
  return /^#play=([a-z0-9]{10})$/.exec(window.location.hash)?.[1] || null;
}

function setAddress(code) {
  const { pathname, search } = window.location;
  window.history.replaceState(null, '', pathname + search + (code ? `#play=${code}` : ''));
}

// ui: what main.js lends out: show(screen), fit(), buildScores(game),
// renderScores(game), sound(powerup target), bumpGoal(goal), leave(note), keys(),
// mode().
export function createOnline(ui) {
  const title = document.title;
  let s = null; // the session, from the click until back in the menu
  let ws = null;

  // ---------------------------------------------------------- connection ---

  function send(msg) {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  function hangUp() {
    if (!ws) return;
    const old = ws;
    ws = null;
    old.onopen = old.onmessage = old.onclose = null;
    old.close(1000);
  }

  function connect() {
    hangUp();
    const socket = new WebSocket(SERVER);
    ws = socket;
    const mine = s;
    let opened = false;
    const timer = setTimeout(() => {
      if (ws === socket && !opened) {
        hangUp();
        lost(mine, false);
      }
    }, CONNECT_TIMEOUT);
    socket.onopen = () => {
      opened = true;
      clearTimeout(timer);
      s.heard = performance.now();
      s.clock = new Clock();
      ask();
      for (let i = 0; i < 5; i++) setTimeout(() => ws === socket && ping(), i * 120);
    };
    socket.onmessage = (e) => {
      s.heard = performance.now();
      const msg = JSON.parse(e.data);
      handlers[msg.t]?.(msg);
    };
    socket.onclose = (e) => {
      clearTimeout(timer);
      if (ws !== socket) return;
      ws = null;
      lost(mine, opened, e.code);
    };
  }

  // Say what we are here for.
  function ask() {
    const hello = { v: PROTOCOL, key: ownKey() };
    if (s.code) send({ t: 'join', ...hello, code: s.code });
    else if (s.friend) send({ t: 'host', ...hello, mode: ui.mode() });
    else if (!document.hidden) send({ t: 'find', ...hello });
  }

  function ping() {
    send({ t: 'ping', c: performance.now() });
  }

  function lost(session, opened, code) {
    if (!s || s !== session) return;
    const now = performance.now();
    if (code === 4001) {
      ui.leave('The game was opened in another tab');
      return;
    }
    const { code: room } = s;
    const tryAgain = { label: 'Try again', fn: () => begin({ friend: true, code: room }) };
    if (!s.reached) {
      if (!room) {
        ui.leave(UNAVAILABLE);
      } else { // came by a friend's link: keep it within reach
        status('');
        panel({ title: 'Can’t join right now', text: `${UNAVAILABLE}.`, buttons: [tryAgain] });
      }
      return;
    }
    s.lostAt ||= now;
    s.playing = false;
    if (s.over) {
      showResult(s.friend ? [tryAgain] : [newStranger]);
      return;
    }
    if (!s.friend) unfind();
    if (s.net) {
      if (now - s.lostAt > COME_BACK) {
        s.net = null;
        panel({
          title: 'Connection lost',
          text: 'The server can’t be reached.',
          buttons: [s.friend ? tryAgain : newStranger],
        });
        return;
      }
      panel({ title: 'Connection lost', text: 'Trying to get back into the game…' });
    } else if (s.practice) {
      status('Offline, playing the computer');
    } else if (now - s.lostAt > 30_000) {
      ui.leave(UNAVAILABLE);
      return;
    } else {
      panel({ title: 'Connecting…' });
    }
    // Keep trying: quickly for a match, patiently otherwise.
    after(s.net ? 700 : Math.min(15_000, 1500 * ++s.tries), connect);
  }

  // ------------------------------------------------------------- session ---

  function begin({ friend = false, code = null }) {
    end();
    if (!SERVER) {
      ui.leave(UNAVAILABLE);
      return;
    }
    s = {
      friend,
      code,
      reached: false, // the server answered at least once
      tries: 0,
      timers: new Set(),
      held: new Map(),
      order: 0,
      dir: STRAIGHT,
      heard: performance.now(),
      practice: null,
      net: null,
    };
    s.beat = setInterval(beat, 500);
    audio.unlock();
    $('#win-screen').hidden = true;
    $('#pause-screen').hidden = true;
    $('#touch-left').hidden = true;
    $('#touch-right').hidden = true;
    $('#app').classList.add('online');
    $('#scores').innerHTML = '';
    $('#goal').textContent = ONLINE_GOAL;
    clearField();
    status('');
    hint('');
    ui.show('game');
    if (friend) panel({ title: 'Connecting…' });
    else search();
    connect();
  }

  // Back to nothing. main.js shows the menu.
  function end() {
    if (!s) return;
    send({ t: 'leave' });
    hangUp();
    clearInterval(s.beat);
    for (const t of s.timers) clearTimeout(t);
    s = null;
    document.title = title;
    setAddress(null);
    panel(null);
    hint('');
    $('#app').classList.remove('online');
    $('#field-wrap').classList.remove('open');
  }

  function after(ms, fn) {
    const mine = s;
    const timer = setTimeout(() => {
      mine.timers.delete(timer);
      if (s === mine) fn();
    }, ms);
    mine.timers.add(timer);
    return timer;
  }

  function stop(timer) {
    clearTimeout(timer);
    s.timers.delete(timer);
  }

  // Pings for the clock, and notices when the line has gone dead.
  function beat() {
    const now = performance.now();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (s.net || now - (s.pinged || 0) > 4000) {
      s.pinged = now;
      ping();
    }
    if (s.playing && now - s.heard > 800) {
      s.bad = true;
      status('Bad connection…');
    }
    if (!document.hidden && now - s.heard > (s.net ? 4000 : 12_000)) {
      const mine = s;
      hangUp();
      lost(mine, true);
    }
  }

  // ------------------------------------------------------------- screens ---

  function panel(content) {
    const el = $('#online-panel');
    el.hidden = !content;
    el.replaceChildren();
    if (s) s.primary = null; // what Space does
    if (!content) return;
    el.style.setProperty('--c', content.color || '#ffff00');
    const add = (tag, className, text) => {
      const node = document.createElement(tag);
      node.className = className;
      node.textContent = text;
      el.append(node);
      return node;
    };
    add('div', 'online-title', content.title);
    if (content.text) add('p', 'online-text', content.text);
    if (content.link) {
      const input = add('input', 'online-link', '');
      input.type = 'text';
      input.readOnly = true;
      input.value = content.link;
      input.setAttribute('aria-label', 'Link to the game');
      input.addEventListener('focus', () => input.select());
    }
    if (content.buttons) {
      const row = add('div', 'online-btns', '');
      for (const { label, fn } of content.buttons) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'yellow-btn';
        b.textContent = label;
        b.addEventListener('click', () => fn(b));
        row.append(b);
      }
      s.primary = () => row.firstChild.click();
    }
  }

  function status(text) {
    const el = $('#space-msg');
    el.textContent = text;
    el.classList.remove('blink');
  }

  function hint(text) {
    $('#online-hint').textContent = text;
    $('#online-hint').hidden = !text;
  }

  function clearField() {
    for (const id of ['#trails', '#top']) {
      const c = $(id);
      const ctx = c.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
    }
  }

  const coarse = () => window.matchMedia('(pointer: coarse)').matches;
  const controls = () => (coarse() ? 'Hold the left or right side of the screen to turn'
    : 'Steer with ← and →');

  function listen(game) {
    game.on('powerup', ({ def }) => ui.sound(def.target));
  }

  function openField(game) {
    s.renderer = new Renderer($('#trails'), $('#top'), game);
    ui.fit();
    s.renderer.clearTrails();
    ui.buildScores(game);
    $('#goal').textContent = game.goal;
    audio.startMusic();
  }

  function invite() {
    const url = linkFor(s.code);
    const buttons = [{ label: 'Copy link', fn: (b) => copy(url, b) }];
    if (navigator.share && coarse()) {
      buttons.unshift({
        label: 'Send link',
        fn: () => navigator.share({ text: 'Play Curve Fever against me', url }).catch(() => {}),
      });
    }
    panel({
      title: 'Play a friend',
      text: s.friendLeft ? 'Your friend left. The same link still works:'
        : 'Send this link to a friend. The game starts when they open it.',
      link: url,
      buttons,
    });
    status('Waiting for your friend');
  }

  function copy(url, button) {
    const done = () => {
      button.textContent = 'Copied';
      setTimeout(() => { button.textContent = 'Copy link'; }, 1500);
    };
    const byHand = () => {
      $('.online-link')?.select();
      if (document.execCommand('copy')) done();
    };
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, byHand);
    else byHand();
  }

  // ------------------------------------------- waiting, with the computer ---

  function search(text = 'Looking for someone to play…') {
    s.net = null;
    s.playing = false;
    panel({ title: text });
    status('Looking for a person…');
    if (s.stepIn) stop(s.stepIn);
    s.stepIn = after(ONLINE_WAIT * 1000, practise);
  }

  function practise() {
    s.stepIn = null;
    const [a, b] = [...PLAYERS].sort(() => Math.random() - 0.5);
    const me = new Curve({ id: 1, name: 'You', color: a.color });
    const computer = new Curve({ id: 2, name: 'Computer', color: b.color });
    computer.bot = true;
    const game = new Game({ mode: 'arcade', players: [me, computer] });
    game.goal = ONLINE_GOAL;
    s.practice = { game, me, acc: 0 };
    listen(game);
    game.on('death', () => {
      audio.play('crash');
      ui.renderScores(game);
    });
    game.on('goal', ui.bumpGoal);
    game.on('roundEnd', () => practiceBreak(practiceRound));
    game.on('gameEnd', (winner) => {
      hint(winner === me ? 'You beat the computer!' : 'The computer wins this one');
      practiceBreak(practise, 2);
    });
    panel(null);
    openField(game);
    if (ws) status('Still looking for a person…');
    hint(`Nobody is here yet, so this is the computer. ${controls()}.`);
    practiceRound(true);
  }

  // Between two rounds: the moment to switch to a person if there is one.
  function practiceBreak(next, pauses = 1) {
    if (s.found) ready();
    else s.practice.timer = after(ROUND_DELAY * 1000 * pauses, next);
  }

  function practiceRound(first) {
    const { game, me } = s.practice;
    game.setupRound();
    me.dir = s.dir;
    ui.renderScores(game);
    s.practice.timer = after(ROUND_DELAY * 1000 * (first === true ? 2 : 1), () => {
      game.start();
      s.practice.acc = 0;
      s.practice.timer = after(3000, () => !s.found && hint(''));
    });
  }

  // Whoever was found is not going to be played after all.
  function unfind() {
    if (s.hurry) stop(s.hurry);
    s.hurry = null;
    s.found = false;
  }

  function ready() {
    if (s.practice) stop(s.practice.timer);
    if (s.stepIn) stop(s.stepIn);
    if (s.hurry) stop(s.hurry);
    s.practice = null;
    s.stepIn = null;
    s.hurry = null;
    hint('');
    clearField();
    status('');
    panel(s.friend
      ? { title: 'Your friend is here!', text: 'It starts when you both have the game in front of you.' }
      : { title: 'Found someone!', text: 'They may have to finish a round against the computer first.' });
    s.found = true;
    if (document.hidden) document.title = 'Your friend is here! – Curve Fever';
    else send({ t: 'ready' });
  }

  // ---------------------------------------------------- from the server ---

  const handlers = {
    pong({ c, s: server }) {
      s.clock.add(c, performance.now(), server);
      s.reached = true;
      s.tries = 0;
      if (!s.net) s.lostAt = 0;
      if (s.practice && !s.found) status('Still looking for a person…');
    },

    hosted({ code }) {
      s.code = code;
      s.net = null;
      s.over = false;
      s.found = false;
      setAddress(code);
      clearField();
      $('#scores').innerHTML = '';
      invite();
      s.friendLeft = false;
    },

    found() {
      s.found = true;
      audio.play('good');
      if (s.practice?.game.state === 'play') {
        hint('Someone is here! You play them next.');
        status('Found a person!');
        s.hurry = after(FINISH_ROUND, ready);
      } else {
        ready();
      }
    },

    match({ you, colors, mode, code, goal, sc }) {
      s.found = false;
      s.over = false;
      s.lostAt = 0;
      s.code = code;
      s.me = you;
      const players = colors.map((c, i) => new Curve({
        id: i + 1, name: i === you ? 'You' : COLOR_NAMES[c], color: PLAYERS[c].color,
      }));
      s.net = new NetGame({
        mode, goal, players, grid: s.grid ||= new Grid(760, 760, Uint16Array),
      });
      players.forEach((p, i) => { p.score = sc[i]; });
      s.fresh = true;
      s.again = false;
      document.title = title;
      panel(null);
      openField(s.net);
    },

    round({ r, z, s: snapshot }) {
      Object.assign(s, { r, z, n: 0, lastK: 0, pending: [], turns: [], playing: true });
      s.clock.shown = undefined;
      s.net.beginRound(snapshot);
      panel(null);
      ui.renderScores(s.net);
      status('Get ready…');
      if (s.fresh) {
        const color = s.net.players[s.me].color;
        const name = COLOR_NAMES[PLAYERS.findIndex((p) => p.color === color)].toLowerCase();
        hint(`You are ${name}. ${controls()}.`);
        after(6000, () => hint(''));
      }
      s.fresh = false;
      const dir = s.dir;
      s.dir = STRAIGHT;
      steer(dir);
    },

    turn(turn) {
      if (turn.r === s.r) s.turns.push(turn);
    },

    s({ r, z, s: snapshot }) {
      if (r !== s.r) return;
      if (s.bad) status('');
      s.bad = false;
      if (z) s.z = z;
      receive(snapshot);
    },

    end({ d, sc, goal, over, w, s: snapshot }) {
      const { net } = s;
      if (snapshot) receive(snapshot);
      net.finishRound(null);
      s.playing = false;
      net.players.forEach((p, i) => { p.score = sc[i]; });
      ui.renderScores(net);
      if (goal !== net.goal) ui.bumpGoal(goal);
      net.goal = goal;
      if (d >= 0) audio.play('crash');
      const other = net.players[1 - s.me];
      status(d < 0 ? 'No point' : d === s.me ? 'You crashed' : `${other.name} crashed`);
      if (over) result(net, w, sc);
    },

    again() {
      if (s.again) return;
      const other = s.net.players[1 - s.me];
      status(`${other.name} wants to play again`);
    },

    gone() {
      s.net = null;
      s.playing = false;
      s.found = false;
      if (s.friend) {
        s.friendLeft = true; // 'hosted' follows
        return;
      }
      s.code = null;
      if (s.over) {
        s.result.text += '. They left.';
        showResult([newStranger]);
        return;
      }
      clearField();
      $('#scores').innerHTML = '';
      search('They left. Looking for someone new…');
      ask();
    },

    err({ e }) {
      const texts = {
        expired: ['This link has expired', 'The game behind it is over.'],
        full: ['This game is full', 'Two people are already playing here.'],
        busy: ['Too many games', 'Try again in a minute.'],
        version: ['There is a new version', 'Reload the page to play online.'],
        idle: ['Are you still there?', 'Nobody was steering your curve.'],
        wait: ['Too many games', 'Yours starts as soon as there is room.'],
      };
      const [heading, text] = texts[e] || ['Something went wrong', 'Try again.'];
      if (e === 'wait') {
        panel({ title: heading, text });
        return;
      }
      if (e === 'expired' && s.over) { // nobody asked for a rematch in time
        showResult(s.friend ? [newFriend] : [newStranger]);
        return;
      }
      const { friend } = s;
      stopEverything();
      if (!friend) {
        panel({
          title: e === 'expired' ? 'Too late' : heading,
          text: e === 'expired' ? 'The game ended while you were away.' : text,
          buttons: [e === 'version' ? reload : newStranger],
        });
      } else {
        panel({ title: heading, text, buttons: e === 'version' ? [reload] : [newFriend, anyStranger] });
      }
    },
  };

  const newStranger = { label: 'New stranger', fn: () => begin({}) };
  const anyStranger = { ...newStranger, label: 'Play a stranger' };
  const reload = { label: 'Reload', fn: () => window.location.reload() };
  const newFriend = { label: 'New link', fn: () => begin({ friend: true }) };

  function stopEverything() {
    for (const t of s.timers) clearTimeout(t);
    s.timers.clear();
    s.stepIn = null;
    s.practice = null;
    s.net = null;
    s.playing = false;
    s.found = false;
    hangUp();
    clearField();
    hint('');
    status('');
    $('#scores').innerHTML = '';
  }

  function receive(snapshot) {
    for (const target of snapshot.e || []) ui.sound(target);
    s.net.receive(snapshot);
    s.pending = s.pending.filter((i) => i.n > snapshot.a[s.me]);
    s.turns = s.turns.filter((i) => i.k > snapshot.k);
  }

  // The final score without the choice of a rematch.
  function showResult(buttons) {
    s.over = false;
    s.net = null;
    status('');
    panel({ ...s.result, buttons });
  }

  function result(net, w, sc) {
    const winner = net.players[w];
    audio.play('win');
    s.over = true;
    s.result = {
      title: w === s.me ? 'You win!' : `${winner.name} wins!`,
      text: `${sc[s.me]} – ${sc[1 - s.me]}`,
      color: winner.color,
    };
    const again = {
      label: 'Play again',
      fn: (b) => {
        if (s.again || !s.over) return;
        s.again = true;
        send({ t: 'again' });
        b.classList.add('waiting');
        status('Waiting for them to agree');
      },
    };
    panel({ ...s.result, buttons: s.friend ? [again] : [again, newStranger] });
  }

  // --------------------------------------------------------------- input ---

  // The key or finger pressed last wins, like in the local game.
  function press(source, dir) {
    s.held.set(source, { dir, order: ++s.order });
    heldChanged();
  }

  function release(source) {
    if (s.held.delete(source)) heldChanged();
  }

  function heldChanged() {
    const last = [...s.held.values()].sort((a, b) => b.order - a.order)[0];
    steer(last ? last.dir : STRAIGHT);
  }

  function steer(dir) {
    if (dir === s.dir) return;
    s.dir = dir;
    if (s.practice) s.practice.me.dir = dir;
    if (!s.playing) return;
    const shown = Math.floor(s.clock.shown ?? 0);
    const k = shown < 1 ? 1 : Math.max(shown, s.lastK) + 1;
    s.lastK = k;
    s.pending.push({ n: ++s.n, k, d: dir });
    send({ t: 'in', r: s.r, n: s.n, k, d: dir });
  }

  function keyDir(code) {
    const own = ui.keys();
    if (code === 'ArrowLeft' || code === 'KeyA' || code === own.left) return LEFT;
    if (code === 'ArrowRight' || code === 'KeyD' || code === own.right) return RIGHT;
    return null;
  }

  // Returns whether the key was used.
  function keydown(e) {
    if (e.code === 'Escape') {
      ui.leave();
      return true;
    }
    if (e.code === 'Space' || (e.code === 'Enter' && !e.target.closest?.('button'))) {
      if (!e.repeat) s.primary?.();
      return true;
    }
    const dir = keyDir(e.code);
    if (dir === null) return false;
    if (!e.repeat) press(e.code, dir);
    return true;
  }

  function keyup(e) {
    if (keyDir(e.code) === null) return false;
    release(e.code);
    return true;
  }

  // Fingers steer anywhere on the screen, so they don't have to cover the field.
  function touches() {
    const app = $('#app');
    app.addEventListener('pointerdown', (e) => {
      if (!s || e.pointerType === 'mouse' || e.target.closest('button, input, a')) return;
      e.preventDefault();
      const box = $('#field').getBoundingClientRect();
      press(e.pointerId, e.clientX < box.left + box.width / 2 ? LEFT : RIGHT);
    });
    for (const type of ['pointerup', 'pointercancel']) {
      window.addEventListener(type, (e) => s && release(e.pointerId));
    }
  }

  function blur() {
    s.held.clear();
    heldChanged();
  }

  // Nobody should be paired with a tab in the background.
  function visibility() {
    if (!s) return;
    if (document.hidden) {
      if (!s.friend && !s.net && !s.over) {
        send({ t: 'leave' });
        unfind();
      }
      return;
    }
    // Phones cut connections in the background without telling the page.
    s.heard = performance.now() - (s.net ? 1500 : 9000);
    ping();
    if (s.friend) {
      if (s.found) ready();
    } else if (!s.net && !s.over && ws?.readyState === WebSocket.OPEN) {
      if (s.practice) status('Still looking for a person…');
      else search();
      ask();
    }
  }

  touches();
  document.addEventListener('visibilitychange', visibility);

  // ---------------------------------------------------------------- loop ---

  function frame(dt, now) {
    const { practice, net } = s;
    const game = practice?.game || net;
    if (!game) return;
    if (practice) {
      if (game.state === 'play') {
        practice.acc += dt;
        while (practice.acc >= 1 / TPS && game.state === 'play') {
          game.update();
          practice.acc -= 1 / TPS;
        }
      }
    } else if (s.playing) {
      const k = Math.floor(s.clock.tick(performance.now(), s.z, dt * 1000));
      if (k >= 1) {
        if (net.state === 'setup') status('');
        net.predict(k, s.me, s.pending, s.turns);
      }
    }
    if (s.practice !== practice || (!practice && s.net !== net)) return; // just ended
    $('#field-wrap').classList.toggle('open', game.openBorders > 0);
    s.renderer.draw(now);
  }

  return {
    get active() { return !!s; },
    stranger: () => begin({}),
    friend: () => begin({ friend: true }),
    join: (code) => begin({ friend: true, code }),
    end,
    frame,
    keydown,
    keyup,
    blur,
    resize: (width) => s.renderer?.resize(width),
  };
}
