// Look of the interface per user (`users.look`, `PUT /api/settings/profile`): "leitsystem" (default) or
// "klassisch". Set as `<html data-look="…">`; colours and shapes are in public/css/app.css.
// The browser remembers the last choice, so that sign-in page and portal already match before the login.

export const LOOKS = ['leitsystem', 'klassisch'];
export const DEFAULT_LOOK = 'leitsystem';
const KEY = 'belegbaum.look';

/** Valid look or the default. */
export function normalizeLook(value) {
  return LOOKS.includes(value) ? value : DEFAULT_LOOK;
}

/** Look last used in this browser (without storage access: default). */
export function storedLook() {
  try {
    return normalizeLook(localStorage.getItem(KEY));
  } catch (_) {
    return DEFAULT_LOOK;
  }
}

/** Apply the look and remember it for the next start. */
export function applyLook(value) {
  const look = normalizeLook(value);
  if (look === DEFAULT_LOOK) delete document.documentElement.dataset.look;
  else document.documentElement.dataset.look = look;
  try {
    localStorage.setItem(KEY, look);
  } catch (_) {
    /* private mode or the like: the look applies only to this session */
  }
  return look;
}
