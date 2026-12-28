// Global type declarations for the frontend (ES modules, no build step).
export {};

declare global {
  interface Window {
    __belegbaum?: any;
    __expT?: any;
    __payT?: any;
  }
}
