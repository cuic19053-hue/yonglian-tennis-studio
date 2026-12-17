const icons = {
  shield: '<path d="m12 2 8 3v6c0 5.4-4.4 9-8 11-3.6-2-8-5.6-8-11V5z"/><path d="m8.5 12 2 2 5-5"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m4 18 5-5 3 2 4-6 5 7"/>',
  frame: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h3m4 8h3"/>',
  sliders: '<path d="M4 6h7m5 0h4M4 12h2m5 0h9M4 18h10m5 0h1"/><circle cx="13.5" cy="6" r="2.3"/><circle cx="8.5" cy="12" r="2.3"/><circle cx="16.5" cy="18" r="2.3"/>',
  scan: '<path d="M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4M5 12h14"/><circle cx="12" cy="12" r="3"/>',
  history: '<path d="M3 6v5h5M3 11a9 9 0 1 1 1.3 5M12 7v5l3 2"/>',
  save: '<path d="M7 18a5 5 0 1 1-.7-10A6.4 6.4 0 0 1 18 9a4.5 4.5 0 0 1 0 9h-1M8 14l3 3 5-6"/>',
  swap: '<path d="M4 9V4h5m11 11v5h-5M4 4l6 6m4 4 6 6M15 4h5v5M4 15v5h5"/>',
  edit: '<path d="m4 15 12-12 5 5-12 12-6 1zM13 6l5 5M4 15l5 5"/>',
  focus: '<path d="M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  landscape: '<rect x="2" y="5" width="20" height="14" rx="2"/>',
  portrait: '<rect x="4.5" y="2" width="15" height="20" rx="2"/>',
  eye: '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  expand: '<path d="M4 10V4h6m4 0h6v6M4 14v6h6m4 0h6v-6"/>',
  move: '<path d="m9 5 3-3 3 3M12 2v20m-3-3 3 3 3-3M5 9l-3 3 3 3m-3-3h20m-3-3 3 3-3 3"/>',
  undo: '<path d="M9 5 3 11l6 6M3 11h12a5 5 0 1 1 0 10h-3"/>',
  plus: '<path d="M5 12h14m-7-7v14"/>',
  zoom: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M7 10h6m-3-3v6"/>',
  minus: '<path d="M5 12h14"/>',
  racket: '<ellipse cx="15.5" cy="8.5" rx="5.2" ry="7.2" transform="rotate(45 15.5 8.5)"/><path d="M10 10 8 16l6-2m-6 2-5 5M12 5l6 6m-8-3 5 5m0-10 5 5m-8 4 7-7"/>',
  limb: '<circle cx="12" cy="5" r="2.5"/><path d="M3 9h18M9 10l1 4-3 7m8-11-1 4 3 7m-7-7h4"/>',
  foot: '<path d="M4 8c4 2 5-1 6-3 3 4 4 6 10 8 2 .8 2 5 0 5H4q-2 0-2-2zM3 15h18m-9-7-2 2m5 0-2 2"/>',
  arrow: '<path d="M3 12h17m-7-7 7 7-7 7" stroke-width="2.5"/>',
  alert: '<path d="M11 4 2 19q-.5 1 1 1h18q1.5 0 1-1L13 4q-1-2-2 0ZM12 9v5m0 3v.3"/>',
  technique: '<path d="m2 13 5-1 3-7 4 14 3-7h5"/>',
};

export function icon(name) {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
}

export function drawIcons() {
  for (const el of document.querySelectorAll("[data-icon]")) el.innerHTML = icon(el.dataset.icon);
}
