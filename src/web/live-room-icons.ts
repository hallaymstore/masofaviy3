const strokes = {
  mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-3 0h6"/>',
  camera: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  flask: '<path d="M9 3h6m-5 0v6l-5.2 8.5A2 2 0 0 0 6.5 21h11a2 2 0 0 0 1.7-3.5L14 9V3m-6 11h8"/>',
  pen: '<path d="m4 16-1 5 5-1L20 8a2.8 2.8 0 0 0-4-4L4 16Zm10-10 4 4M12 21h9"/>',
  screen: '<rect x="3" y="3.5" width="18" height="13" rx="2"/><path d="M12 16.5v4m-4 0h8M9.5 10 12 7.5l2.5 2.5M12 7.5V13"/>',
  slides: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8.5 8h7m-7 4h7m-7 4h4"/>',
  muteAll: '<path d="M3 3l18 18M9 9v3a3 3 0 0 0 4.7 2.5M10 3.8A3 3 0 0 1 15 6v4m4 1v1a7 7 0 0 1-.7 3M5 11v1a7 7 0 0 0 10.5 6M12 19v3"/>',
  hand: '<path d="M8 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v5a7 7 0 0 1-7 7h-1c-2 0-4-1-5-3l-3-4a1.6 1.6 0 0 1 2.5-2L8 14"/>',
  headphones: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="12" width="5" height="8" rx="2"/><rect x="16" y="12" width="5" height="8" rx="2"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4V5m4 4a4 4 0 0 1 0 6m2.5-8.5a7 7 0 0 1 0 11"/>',
  chat: '<path d="M20 11.5a8 8 0 0 1-8 8c-1.2 0-2.4-.2-3.5-.8L4 20l1.3-4.1A8 8 0 1 1 20 11.5Z"/><path d="M8 11.5h.1m3.9 0h.1m3.9 0h.1"/>',
  record: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  expand: '<path class="studio-expand" d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/><path class="studio-collapse" d="M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5"/>',
} as const;

export function studioIcon(icon: keyof typeof strokes, slash: 'off' | 'on' | null = null): string {
  return `<svg class="studio-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${strokes[icon]}${slash ? `<path class="studio-slash studio-slash-${slash}" d="M3 3l18 18"/>` : ''}</svg>`;
}

export function studioControl(id: string, icon: keyof typeof strokes, label: string, title: string = label, pressed = false, slash: 'off' | 'on' | null = null): string {
  return `<button type="button" id="${id}" class="ico-btn studio-control" title="${title}"${pressed ? ' aria-pressed="false"' : ''}>${studioIcon(icon, slash)}<span class="studio-control-label">${label}</span></button>`;
}
