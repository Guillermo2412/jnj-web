export const turns = [
  { id: '1', label: '19 de diciembre · 6:00 a. m. a 12:00 p. m.', start: '2026-12-19T06:00:00-06:00', end: '2026-12-19T12:01:00-06:00' },
  { id: '2', label: '19 de diciembre · 12:01 p. m. a 6:00 p. m.', start: '2026-12-19T12:01:00-06:00', end: '2026-12-19T18:01:00-06:00' },
  { id: '3', label: '19 de diciembre · 6:01 p. m. a medianoche', start: '2026-12-19T18:01:00-06:00', end: '2026-12-20T00:00:00-06:00' },
  { id: '4', label: '20 de diciembre · 5:00 a. m. a 1:00 p. m.', start: '2026-12-20T05:00:00-06:00', end: '2026-12-20T13:01:00-06:00' },
] as const;

export const turnPhotoLimit = 10;
export const maxPhotoLimit = 15;
export const turnRoute = /^\/turno\/([1-4]|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/;

export function turnStatus(turn: { start: string; end: string }, now = Date.now(), endsAt = Date.parse(turn.end), paused = false) {
  if (now < Date.parse(turn.start)) return 'pending';
  if (now >= endsAt) return 'closed';
  if (paused) return 'paused';
  return 'open';
}
