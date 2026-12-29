'use strict';
// The parts that differ per operating system, behind the interfaces the Windows versions defined.
const OS = { win32: 'win', darwin: 'mac' }[process.platform] || 'linux';

// What the settings window needs to know. Parts of the page marked data-os / data-feature follow this.
const INFO = {
  win: { os: 'win', capture: 'PresentMon', limiter: true, optiscaler: true, launcher: false },
  linux: { os: 'linux', capture: 'MangoHud', limiter: true, optiscaler: false, launcher: true },
  mac: { os: 'mac', capture: 'Metal HUD', limiter: false, optiscaler: false, launcher: true },
}[OS];

function createHelper() {
  if (OS === 'linux') { const { LinuxHelper } = require('./linux/helper'); return new LinuxHelper(); }
  if (OS === 'mac') { const { MacHelper } = require('./mac/helper'); return new MacHelper(); }
  const { Helper } = require('./helper');
  return new Helper();
}

function createCapture(dataDir) {
  if (OS === 'linux') { const { MangoHud } = require('./linux/mangohud'); return new MangoHud(dataDir); }
  if (OS === 'mac') { const { MetalHud } = require('./mac/metalhud'); return new MetalHud(dataDir); }
  const { PresentMon } = require('./presentmon');
  return new PresentMon();
}

function createLimiter(capture, gameOf) {
  if (OS === 'linux') { const { MangoLimiter } = require('./linux/mangohud'); return new MangoLimiter(capture, gameOf); }
  if (OS === 'mac') {
    const { recommendCap } = require('./rtss');
    return { locate: async () => null, isRunning: async () => false, brokerReady: () => false, readProfile: () => null, applyCap: async () => ({ ok: false, message: 'Not available on macOS.' }), recommendCap };
  }
  return require('./rtss');
}

function createMedia() {
  if (OS === 'linux') { const { LinuxMedia } = require('./linux/media'); return new LinuxMedia(); }
  if (OS === 'mac') { const { MacMedia } = require('./mac/media'); return new MacMedia(); }
  const { Media } = require('./media');
  return new Media();
}

module.exports = { OS, INFO, createHelper, createCapture, createLimiter, createMedia };
