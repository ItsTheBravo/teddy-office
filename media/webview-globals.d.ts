// Type declarations for the webview scripts (type-checked only, never shipped as code).
interface VsCodeWebviewApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeWebviewApi;

/** The shared namespace the classic scripts (art.js, world.js, life.js, hd.js, office.js) add themselves to. */
interface Window {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Teddy: any;
}

// eslint-disable-next-line no-var, @typescript-eslint/no-explicit-any
declare var Teddy: any;
