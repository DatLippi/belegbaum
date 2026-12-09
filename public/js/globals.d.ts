// Globale Typ-Deklarationen für das Frontend (ES-Module, kein Build-Schritt).
export {};

declare global {
  interface Window {
    __belegbaum?: any;
    __expT?: any;
    __payT?: any;
  }
}
