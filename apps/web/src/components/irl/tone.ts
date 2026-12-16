/** Låg = orange (kräver uppmärksamhet), annars neutral — inga färgglada toner (2026-12). */
export function irlLevelTone(level: number): string {
  if (level <= 3) return 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange';
  if (level <= 6) return 'bg-canvas-muted text-foreground-muted dark:bg-movexum-vit/5 dark:text-movexum-vit/80';
  return 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit';
}
