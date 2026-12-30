(function () {
  var root = document.documentElement;
  try {
    if (window.location.search.includes('mode=spotlight')) {
      root.dataset.spotlightWindow = 'true';
    }
    var raw = localStorage.getItem('claw.settings.v2') || localStorage.getItem('claw-settings');
    var parsed = raw ? JSON.parse(raw) : null;
    var state =
      parsed && typeof parsed === 'object'
        ? parsed.state && typeof parsed.state === 'object'
          ? parsed.state
          : parsed
        : null;
    var theme =
      state && (state.theme === 'dark' || state.theme === 'light' || state.theme === 'system')
        ? state.theme
        : 'light';
    var resolved =
      theme === 'system'
        ? window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : theme;
    root.classList.remove('dark', 'light');
    root.classList.add(resolved);
    var presets = {
      'cherry-green': 1,
      'cherry-crimson': 1,
      graphite: 1,
      'cobalt-blue': 1,
      'claude-amber': 1,
      violet: 1,
    };
    root.dataset.themePreset =
      state &&
      typeof state.themePreset === 'string' &&
      Object.prototype.hasOwnProperty.call(presets, state.themePreset)
        ? state.themePreset
        : 'cobalt-blue';
    if (state && (state.fontSize === 'sm' || state.fontSize === 'md' || state.fontSize === 'lg')) {
      root.dataset.fontSize = state.fontSize;
    }
    if (state && (state.messageDensity === 'compact' || state.messageDensity === 'comfortable')) {
      root.dataset.density = state.messageDensity;
    }
  } catch (_) {
    root.classList.remove('dark', 'light');
    root.classList.add('light');
    root.dataset.themePreset = 'cobalt-blue';
  }
})();
