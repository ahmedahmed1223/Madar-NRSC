// Applies the saved day/night, motion and text-size preferences before the app renders (no flash of the wrong look).
(function () {
  document.documentElement.setAttribute('data-ui-style', 'modern');
  document.documentElement.setAttribute('data-midone-palette', 'editorial');
  try {
    var saved = localStorage.getItem('nrcs-theme');
    var dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (dark) document.documentElement.classList.add('dark');
    var palette = localStorage.getItem('nrcs-color-palette');
    if (palette) document.documentElement.setAttribute('data-color-palette', palette);
    var isUiStyle = function (value) { return value === 'modern' || value === 'classic' || value === 'midone'; };
    var deviceUiStyle = localStorage.getItem('nrcs-ui-style');
    var organizationUiStyle = localStorage.getItem('nrcs-org-ui-style');
    var uiStyle = isUiStyle(deviceUiStyle) ? deviceUiStyle : isUiStyle(organizationUiStyle) ? organizationUiStyle : 'modern';
    document.documentElement.setAttribute('data-ui-style', uiStyle);
    // Match only Midone's four broadcast screens. The application releases this
    // temporary override on login, denied access, or leaving the workspace.
    if (!dark && uiStyle === 'midone' && /^\/(on-air|studio-screen|monitor-room|breaking)(?:\/|$)/.test(window.location && window.location.pathname)) {
      document.documentElement.setAttribute('data-broadcast-appearance', 'dark');
      document.documentElement.classList.add('dark');
      var chrome = document.querySelector('meta[name="theme-color"]');
      if (chrome) chrome.setAttribute('content', '#0b1120');
    }
    var midonePalette = localStorage.getItem('nrcs-midone-palette');
    document.documentElement.setAttribute('data-midone-palette', midonePalette === 'organization' ? 'organization' : 'editorial');
    if (localStorage.getItem('nrcs-reduce-motion') === '1') document.documentElement.classList.add('reduce-motion');
    var scale = localStorage.getItem('nrcs-text-scale');
    if (scale === 'compact' || scale === 'large' || scale === 'larger') document.documentElement.setAttribute('data-text-scale', scale);
  } catch (e) {
    /* storage unavailable: stay in day mode */
  }
})();
