/* Морской бой на четверых — набор SVG-иконок */
(function () {
  const P = {
    anchor: '<circle cx="12" cy="5" r="2.3"/><path d="M12 7.3V21M5 13H2.6a9.4 9.4 0 0 0 18.8 0H19M8.5 10h7"/>',
    helm: '<circle cx="12" cy="12" r="7.2"/><circle cx="12" cy="12" r="2.2"/><path d="M12 1.8v4M12 18.2v4M1.8 12h4M18.2 12h4M4.8 4.8l2.8 2.8M16.4 16.4l2.8 2.8M19.2 4.8l-2.8 2.8M7.6 16.4l-2.8 2.8"/>',
    bolt: '<path d="M13.2 2.2 4.4 13.6h6.4l-1 8.2 8.8-11.4h-6.4l1-8.2Z"/>',
    skull: '<path d="M12 2.3a8 8 0 0 0-8 8c0 2.6 1.2 4.5 3 5.7V20h10v-4c1.8-1.2 3-3.1 3-5.7a8 8 0 0 0-8-8Z"/><circle cx="8.8" cy="11.1" r="1.6"/><circle cx="15.2" cy="11.1" r="1.6"/><path d="M10 20v-2.5M14 20v-2.5M10.6 14.7h2.8"/>',
    arrowRight: '<path d="M4 12h15M13 6l6 6-6 6"/>',
    arrowLeft: '<path d="M20 12H5M11 6l-6 6 6 6"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21V5.5Z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20M8 7.5h7M8 11h5"/>',
    chart: '<path d="M4 20v-7M10 20V5M16 20v-10M21.5 20H2.5"/>',
    gear: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 8.9 19.35a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.55-1.03 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08A1.7 1.7 0 0 0 10.1 3.1V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.56 1.03Z"/>',
    target: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.6"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    clock: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.2V12l3.4 2"/>',
    ship: '<path d="M3 15.5h18l-2.4 4.4a2 2 0 0 1-1.8 1.1H7.2a2 2 0 0 1-1.8-1.1L3 15.5Z"/><path d="M6 15.5V11h12v4.5M9 11V7.5h6V11M12 7.5V4.5M10 4.5h4"/>',
    rotate: '<path d="M20 11a8 8 0 0 0-14.6-4.5L3.5 8.5M3.5 3.5v5h5M4 13a8 8 0 0 0 14.6 4.5l1.9-2M20.5 20.5v-5h-5"/>',
    shuffle: '<path d="M3 7h3.5c2 0 3.6 1 4.8 2.6l2.4 3.4c1.2 1.7 2.8 2.8 4.8 2.8H21M3 17h3.5c1.2 0 2.3-.4 3.2-1.1M14.3 8.1c.9-.7 2-1.1 3.2-1.1H21M18 4l3 3-3 3M18 12.5l3 3-3 3"/>',
    trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l.9 12.2a1.8 1.8 0 0 0 1.8 1.6h5.6a1.8 1.8 0 0 0 1.8-1.6L17.5 7M10 11v6M14 11v6"/>',
    check: '<path d="M4.5 12.5 9.5 17.5 19.5 6.5"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    pause: '<path d="M8 5v14M16 5v14" stroke-width="2.8"/>',
    trophy: '<path d="M7 4h10v5a5 5 0 0 1-10 0V4ZM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3M12 14v4M8 21h8M9.5 18h5"/>',
    volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5ZM15.5 9a4.3 4.3 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
    vibrate: '<rect x="8" y="4" width="8" height="16" rx="2"/><path d="M4.5 9v6M2 10.5v3M19.5 9v6M22 10.5v3"/>',
    gauge: '<path d="M4.2 17.5a8.8 8.8 0 1 1 15.6 0"/><path d="M12 14l4-4.5"/><circle cx="12" cy="14" r="1.3"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3Z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.2"/>',
    eye: '<path d="M2.3 12S5.7 5.5 12 5.5 21.7 12 21.7 12 18.3 18.5 12 18.5 2.3 12 2.3 12Z"/><circle cx="12" cy="12" r="3"/>',
    lock: '<rect x="4.5" y="10" width="15" height="10.5" rx="2.2"/><path d="M8 10V7.3a4 4 0 0 1 8 0V10M12 14v3"/>',
    shield: '<path d="M12 2.5 4.5 5.5v6c0 4.6 3.2 8.2 7.5 10 4.3-1.8 7.5-5.4 7.5-10v-6L12 2.5Z"/><path d="M8.8 12.2l2.2 2.2 4.2-4.5"/>',
    wave: '<path d="M2 8c2.5 0 2.5 2 5 2s2.5-2 5-2 2.5 2 5 2 2.5-2 5-2M2 14c2.5 0 2.5 2 5 2s2.5-2 5-2 2.5 2 5 2 2.5-2 5-2"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.2a3.2 3.2 0 0 1 0 5.6M17.5 14.2c2 .7 3.5 2.7 3.5 5.1"/>',
    home: '<path d="M3.5 11 12 3.5 20.5 11M5.5 9.5V20h13V9.5M10 20v-5.5h4V20"/>',
    sparkle: '<path d="M12 2.5 14 9l6.5 2-6.5 2-2 6.5-2-6.5L3.5 11 10 9l2-6.5ZM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"/>',
    play: '<path d="M7 4.5v15l12-7.5L7 4.5Z"/>',
    crown: '<path d="M3 8.2 7 12l5-7.6L17 12l4-3.8-1.9 10.8H4.9L3 8.2Zm2.2 11.2h13.6v1.8H5.2v-1.8Z"/>',
    flame: '<path d="M12.6 1.8c.4 3.6-2 5.5-3.7 7.6-1.6 2-2.8 3.8-2.8 6.3A6.1 6.1 0 0 0 12.2 22a6 6 0 0 0 6-6c0-2.4-1.1-4.2-2.3-5.7-.3 1.4-1 2.4-2 3 .4-3.7-.6-8.3-1.3-11.5Z"/><path d="M12 22c-1.9 0-3.4-1.5-3.4-3.4 0-1.6.9-2.6 1.9-3.8.6-.7 1.2-1.5 1.5-2.6.9 1.3 3.4 3.5 3.4 6.4 0 1.8-1.5 3.4-3.4 3.4Z" fill="#fff3b0" opacity=".78" stroke="none"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.5 1.5"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.5-1.5"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15h-.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    wifi: '<path d="M2.5 9a14 14 0 0 1 19 0M6 12.5a9 9 0 0 1 12 0M9.5 16a4 4 0 0 1 5 0"/><circle cx="12" cy="19.4" r="1.1" fill="currentColor" stroke="none"/>'
  };

  function icon(name, cls) {
    const body = P[name];
    if (!body) return '';
    const filled = name === 'play' || name === 'crown' || name === 'flame';
    if (filled) {
      return '<svg class="ico fill ' + (cls || '') + '" viewBox="0 0 24 24" aria-hidden="true">' + body + '</svg>';
    }
    return '<svg class="ico ' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  const AVATARS = { 1: 'anchor', 2: 'helm', 3: 'bolt', 4: 'skull' };
  const PLAYER_COLORS = {
    1: { pc: '#4ddcff', rgb: '77,220,255', pc2: '#1b93dc' },
    2: { pc: '#ffc65a', rgb: '255,198,90', pc2: '#ef8a28' },
    3: { pc: '#5ce3a7', rgb: '92,227,167', pc2: '#1ea678' },
    4: { pc: '#ff7ba8', rgb: '255,123,168', pc2: '#d94373' }
  };
  const CONFETTI_COLORS = ['#ffc65a', '#4ddcff', '#ff7ba8', '#5ce3a7', '#ffe7a6', '#ff9d3c', '#9cb9ff'];

  window.SBIcons = { icon, AVATARS, PLAYER_COLORS, CONFETTI_COLORS };
})();
