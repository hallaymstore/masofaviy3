import { esc } from './ui-renderer.js';

export function renderLectureWhiteboard(bp: string): string {
  return `<a class="btn btn-primary" id="lecture-whiteboard" href="${esc(bp)}/boards" target="_blank" rel="noopener">Doskani ochish ↗</a>`;
}
