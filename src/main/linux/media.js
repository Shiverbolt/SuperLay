'use strict';
// Music on Linux: MPRIS, the D-Bus interface every desktop player and browser offers, through systemd's busctl.
const { execFile } = require('child_process');

const PREFIX = 'org.mpris.MediaPlayer2.';
const OBJ = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';

function bus(args) {
  return new Promise((resolve) => execFile('busctl', ['--user', '--json=short', '--timeout=2', ...args], { timeout: 4000 }, (err, out) => {
    if (err) return resolve(null);
    try { resolve(out.trim() ? JSON.parse(out) : {}); } catch { resolve({}); }
  }));
}

/** busctl's { type, data } for a player's Metadata -> { title, artist, album } */
function readMetadata(m) {
  const v = (k) => m?.data?.[k]?.data;
  const artist = v('xesam:artist');
  return { title: v('xesam:title') || '', artist: Array.isArray(artist) ? artist.join(', ') : artist || '', album: v('xesam:album') || '' };
}

const playerName = (bus) => {
  const s = bus.slice(PREFIX.length).split('.')[0];
  return { spotify: 'Spotify', firefox: 'Firefox', chromium: 'Chromium', chrome: 'Chrome', brave: 'Brave', vlc: 'VLC', mpv: 'mpv' }[s.toLowerCase()] || s.charAt(0).toUpperCase() + s.slice(1);
};

class LinuxMedia {
  start() {}
  stop() {}

  async current() {
    const names = ((await bus(['list'])) || []);
    const players = (Array.isArray(names) ? names : []).map((n) => n.name).filter((n) => n?.startsWith(PREFIX) && !/playerctld$/.test(n));
    const all = await Promise.all(players.map(async (name) => ({ name, status: (await bus(['get-property', name, OBJ, PLAYER, 'PlaybackStatus']))?.data || '' })));
    // the one playing, else the one used last, else any that is open
    return all.find((p) => p.status === 'Playing') || all.find((p) => p.name === this.lastName) || all.find((p) => p.status === 'Paused') || null;
  }

  async state(action = 'state') {
    const p = await this.current();
    if (!p) return { ok: true, action, active: false, fallback: false, app: '', title: '', artist: '', album: '', playing: false, status: '', error: null };
    this.lastName = p.name;
    const meta = readMetadata(await bus(['get-property', p.name, OBJ, PLAYER, 'Metadata']));
    return { ok: true, action, active: true, fallback: false, app: playerName(p.name), ...meta, playing: p.status === 'Playing', status: p.status, error: null };
  }

  async act(method) {
    const p = await this.current();
    if (p) {
      await bus(['call', p.name, OBJ, PLAYER, method]);
      await new Promise((r) => setTimeout(r, 350));     // let the player update what it reports
    }
    return this.state(method);
  }
  playPause() { return this.act('PlayPause'); }
  next() { return this.act('Next'); }
  prev() { return this.act('Previous'); }
}

module.exports = { LinuxMedia, readMetadata, playerName };
