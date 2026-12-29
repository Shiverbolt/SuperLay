'use strict';
// Music on macOS: Music and Spotify through AppleScript, the control macOS still offers to other apps. The first
// use asks "SuperLay wants to control Spotify". Players that aren't open are never started.
const { execFile } = require('child_process');

const SEP = '\u001f';
const PLAYERS = ['Spotify', 'Music'];
const VERBS = { playPause: 'playpause', next: 'next track', prev: 'previous track' };

const osa = (script) => new Promise((resolve) => execFile('/usr/bin/osascript', ['-e', script], { timeout: 6000 }, (e, out) => resolve(e ? null : String(out).replace(/\n$/, ''))));
const query = (app) => `if application "${app}" is running then
tell application "${app}"
set s to player state as text
if s is "stopped" then return s
return s & "${SEP}" & name of current track & "${SEP}" & artist of current track & "${SEP}" & album of current track
end tell
end if`;

function parsePlayer(app, out) {
  if (!out) return null;
  const [status, title = '', artist = '', album = ''] = out.split(SEP);
  return status === 'stopped' ? null : { app: app === 'Music' ? 'Apple Music' : app, id: app, status, title, artist, album, playing: status === 'playing' };
}

class MacMedia {
  start() {}
  stop() {}

  async current() {
    const all = (await Promise.all(PLAYERS.map(async (p) => parsePlayer(p, await osa(query(p)))))).filter(Boolean);
    return all.find((p) => p.playing) || all.find((p) => p.id === this.last) || all[0] || null;
  }
  async state(action = 'state') {
    const p = await this.current();
    if (!p) return { ok: true, action, active: false, fallback: false, app: '', title: '', artist: '', album: '', playing: false, status: '', error: null };
    this.last = p.id;
    return { ok: true, action, active: true, fallback: false, error: null, ...p };
  }
  async act(kind) {
    const p = await this.current();
    if (p) { await osa(`tell application "${p.id}" to ${VERBS[kind]}`); await new Promise((r) => setTimeout(r, 350)); }
    return this.state(kind);
  }
  playPause() { return this.act('playPause'); }
  next() { return this.act('next'); }
  prev() { return this.act('prev'); }
}

module.exports = { MacMedia, parsePlayer };
