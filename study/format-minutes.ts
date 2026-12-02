/** Whole minutes as the board writes them: "45 min", "2 h", "1 h 05", "2 h 15". */
export function minutesLabel(minutes: number) {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')}`;
}

/** "1 h 45 di 2 h". */
export const minutesOf = (used: number, total: number) => `${minutesLabel(used)} di ${minutesLabel(total)}`;

/** "tra 3 settimane" for the forecast figure; `days` counts from today. */
export function relativeDays(days: number) {
  if (days <= 0) return 'oggi';
  if (days === 1) return 'domani';
  if (days < 14) return `tra ${days} giorni`;
  return `tra ${Math.round(days / 7)} settimane`;
}
