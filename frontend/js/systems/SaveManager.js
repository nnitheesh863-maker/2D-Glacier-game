import { Storage } from '../utils/Storage.js';

/**
 * Coordinates localStorage persistence for profiles, settings, progress, and local leaderboard rankings.
 * Runs 100% standalone in the browser with no backend required.
 */
export class SaveManager {
  constructor(eventBus) {
    this.eventBus = eventBus;
    this.data = Storage.load();
    this.connectionState = {
      online: false,
      storageMode: 'local',
      activeClimbers: 1,
    };
  }

  getProfile() {
    return this.data.profile;
  }

  getSettings() {
    return this.data.settings;
  }

  getProgress() {
    return this.data.progress;
  }

  updateSettings(partial) {
    this.data.settings = { ...this.data.settings, ...partial };
    Storage.save(this.data);
    this.eventBus.emit('settings:updated', this.data.settings);
  }

  async setDisplayName(displayName) {
    const clean = String(displayName || '').trim().slice(0, 24) || 'Guest Climber';
    this.data.profile.displayName = clean;
    this.data.profilesByName = this.data.profilesByName || {};
    this.data.profilesByName[clean.toLowerCase()] = {
      profile: { ...this.data.profile },
      progress: structuredClone(this.data.progress),
    };
    Storage.save(this.data);
    this.eventBus.emit('profile:updated', this.data.profile);
  }

  async selectOrCreateClimber(displayName, forceNew = false) {
    const clean = String(displayName || '').trim().slice(0, 24) || 'Guest Climber';
    const currentName = this.data.profile.displayName;
    if (!forceNew && clean === currentName) {
      await this.setDisplayName(clean);
      return;
    }

    // Save current named profile snapshot before switching
    this.data.profilesByName = this.data.profilesByName || {};
    if (currentName && currentName !== 'Guest Climber') {
      this.data.profilesByName[currentName.toLowerCase()] = {
        profile: { ...this.data.profile },
        progress: structuredClone(this.data.progress),
      };
    }

    // If previous user was Guest Climber and not forcing fresh, claim its progress under this name
    if (!forceNew && currentName === 'Guest Climber' && !this.data.profilesByName[clean.toLowerCase()]) {
      await this.setDisplayName(clean);
      return;
    }

    // Restore existing saved climber by name, or create a brand-new climber profile
    const saved = !forceNew ? this.data.profilesByName[clean.toLowerCase()] : null;
    if (saved) {
      this.data.profile = { ...saved.profile, displayName: clean };
      this.data.progress = structuredClone(saved.progress);
      Storage.save(this.data);
      this.eventBus.emit('profile:updated', this.data.profile);
      this.eventBus.emit('progress:updated', this.data.progress);
      await this.setDisplayName(clean);
      return;
    }

    await this.switchNewClimber(clean);
  }

  async switchNewClimber(displayName) {
    const clean = String(displayName || '').trim().slice(0, 24) || 'New Climber';
    const freshId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? `cb_${crypto.randomUUID().slice(0, 12)}`
        : `cb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    this.data.profile = { playerId: freshId, displayName: clean, token: '' };
    this.data.progress = {
      unlockedLevel: 1,
      totalScore: 0,
      levels: {},
      stats: { totalFlashes: 0, perfectFlashes: 0, totalDeaths: 0, totalPlayTime: 0 },
    };
    Storage.save(this.data);
    this.eventBus.emit('profile:updated', this.data.profile);
    this.eventBus.emit('progress:updated', this.data.progress);
    await this.setDisplayName(clean);
  }

  recordLevelResult(levelId, result) {
    const key = String(levelId);
    const prev = this.data.progress.levels[key] || {
      completed: false,
      bestScore: 0,
      stars: 0,
      bestTime: null,
      perfectFlashes: 0,
      deaths: 0,
    };

    const updated = {
      completed: true,
      bestScore: Math.max(prev.bestScore, result.score),
      stars: Math.max(prev.stars, result.stars),
      bestTime: prev.bestTime === null ? result.completionTime : Math.min(prev.bestTime, result.completionTime),
      perfectFlashes: Math.max(prev.perfectFlashes, result.perfectFlashes),
      deaths: prev.completed ? Math.min(prev.deaths, result.deaths) : result.deaths,
    };

    this.data.progress.levels[key] = updated;
    if (levelId >= this.data.progress.unlockedLevel && levelId < 5) {
      this.data.progress.unlockedLevel = levelId + 1;
    }

    this.data.progress.totalScore = Object.values(this.data.progress.levels).reduce(
      (sum, lvl) => sum + (lvl.bestScore || 0),
      0
    );
    this.data.progress.stats.totalFlashes += result.perfectFlashes + result.goodFlashes + result.missedFlashes;
    this.data.progress.stats.perfectFlashes += result.perfectFlashes;
    this.data.progress.stats.totalDeaths += result.deaths;
    this.data.progress.stats.totalPlayTime = Number(
      (this.data.progress.stats.totalPlayTime + result.completionTime).toFixed(2)
    );

    this.data.profilesByName = this.data.profilesByName || {};
    this.data.profilesByName[this.data.profile.displayName.toLowerCase()] = {
      profile: { ...this.data.profile },
      progress: structuredClone(this.data.progress),
    };
    Storage.save(this.data);
    this.eventBus.emit('progress:updated', this.data.progress);
  }

  async fetchLeaderboard(levelId = 'all') {
    const snapshots = { ...(this.data.profilesByName || {}) };
    const activeKey = this.data.profile.displayName.toLowerCase();
    snapshots[activeKey] = {
      profile: this.data.profile,
      progress: this.data.progress,
    };

    const entries = Object.values(snapshots)
      .map(({ profile, progress }) => {
        const levels = progress?.levels || {};
        const completedCount = Object.values(levels).filter((l) => l.completed).length;
        const lvl = levels[String(levelId)];
        return {
          playerId: profile.playerId,
          displayName: profile.displayName,
          totalScore: progress?.totalScore || 0,
          score: levelId === 'all' ? (progress?.totalScore || 0) : (lvl?.bestScore || 0),
          stars: levelId === 'all'
            ? Object.values(levels).reduce((s, l) => s + (l.stars || 0), 0)
            : (lvl?.stars || 0),
          completedCount,
          perfectFlashes: levelId === 'all'
            ? (progress?.stats?.perfectFlashes || 0)
            : (lvl?.perfectFlashes || 0),
          completionTime: levelId === 'all' ? null : (lvl?.bestTime || null),
          status: levelId === 'all'
            ? (completedCount >= 5 ? 'Summit Cleared' : completedCount > 0 ? 'In Progress' : 'Exploring')
            : 'Cleared',
        };
      })
      .filter((e) => e.score > 0 || (levelId === 'all' && e.playerId === this.data.profile.playerId))
      .sort((a, b) => b.score - a.score || (a.completionTime ?? Infinity) - (b.completionTime ?? Infinity))
      .slice(0, 12);

    return { source: 'local', entries };
  }

  async connectBackend() {
    this.connectionState.online = false;
    this.connectionState.storageMode = 'local';
    this.eventBus.emit('connection:updated', this.connectionState);
  }

  emitLiveEvent() {
    // Frontend-only mode: no remote socket relay
  }
}
