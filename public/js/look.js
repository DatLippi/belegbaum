// Optik der Oberfläche je Benutzer (`users.look`, `PUT /api/settings/profile`): „leitsystem“ (Standard) oder
// „klassisch“. Gesetzt als `<html data-look="…">`; die Farben und Formen stehen in public/css/app.css.
// Der Browser merkt sich die letzte Wahl, damit Anmeldeseite und Portal vor dem Login schon passen.

export const LOOKS = ['leitsystem', 'klassisch'];
export const DEFAULT_LOOK = 'leitsystem';
const KEY = 'belegbaum.look';

/** Gültige Optik oder der Standard. */
export function normalizeLook(value) {
  return LOOKS.includes(value) ? value : DEFAULT_LOOK;
}

/** Zuletzt in diesem Browser verwendete Optik (ohne Speicherzugriff: Standard). */
export function storedLook() {
  try {
    return normalizeLook(localStorage.getItem(KEY));
  } catch (_) {
    return DEFAULT_LOOK;
  }
}

/** Optik anwenden und für den nächsten Start merken. */
export function applyLook(value) {
  const look = normalizeLook(value);
  if (look === DEFAULT_LOOK) delete document.documentElement.dataset.look;
  else document.documentElement.dataset.look = look;
  try {
    localStorage.setItem(KEY, look);
  } catch (_) {
    /* privater Modus o. Ä.: Optik gilt nur für diese Sitzung */
  }
  return look;
}
