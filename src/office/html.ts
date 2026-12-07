import { randomBytes } from 'crypto';
import * as vscode from 'vscode';

/** Webview scripts, loaded in this order. Each adds itself to window.Teddy. */
export const WEBVIEW_SCRIPTS = ['art.js', 'bears.js', 'fine.js', 'world.js', 'life.js', 'hd.js', 'office.js'];

/**
 * The office webview's HTML. Strict CSP: our own stylesheet and nonce'd scripts only, no inline styles or
 * event handlers. The pixel office is drawn on a canvas by media/*.js; everything else is plain DOM.
 */
export function getOfficeHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomBytes(16).toString('base64');
  const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', file)).toString();
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  const scripts = WEBVIEW_SCRIPTS.map((file) => `  <script nonce="${nonce}" src="${media(file)}"></script>`).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${media('office.css')}">
  <title>Teddy Office</title>
</head>
<body>
  <div class="app">
    <header class="hud hud-top">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">&#x1F9F8;</span>
        <h1>Teddy Office</h1>
        <span class="clock-text" id="clock-text"></span>
        <span class="state-pill" id="office-state"></span>
      </div>
      <div class="usage" id="usage" title="">
        <span class="usage-text" id="usage-text">Today: 0 tokens</span>
        <span class="meter" aria-hidden="true"><span class="meter-fill" id="usage-fill"></span></span>
      </div>
      <nav class="actions" aria-label="Office actions">
        <button class="btn" data-cmd="newTask" title="Give a bear a task">New task</button>
        <button class="btn secondary" data-action="build" id="build-btn" aria-pressed="false" title="Move, add and remove furniture">Build</button>
        <button class="btn secondary" data-cmd="addBear" title="Add a bear to the roster">Add bear</button>
        <button class="btn secondary" data-cmd="toggleDemo" id="demo-btn" aria-pressed="false" title="Pretend work so you can watch the bears; nothing is sent to Copilot">Demo</button>
        <button class="btn secondary icon" data-action="sound" id="sound-btn" aria-pressed="false" title="Sound on or off">&#x1F507;</button>
        <button class="btn secondary" id="hd-btn" aria-pressed="true" title="HD-2D look on/off">HD</button>
        <button class="btn secondary" data-cmd="exportAgents" title="Export the bears as Copilot custom agents (.github/agents)">Export agents</button>
        <button class="btn danger" data-cmd="stopAll" id="stop-all-btn" title="Stop every bear and hold the queue">Stop all</button>
      </nav>
    </header>

    <div class="banner" id="banner" role="status" hidden>
      <span id="banner-text"></span>
      <button class="btn small" data-cmd="resume" id="banner-resume" hidden>Resume</button>
    </div>

    <main class="stage" id="stage">
      <canvas id="world" role="img" aria-label="The office: bears at work"></canvas>
      <button class="btn secondary small cam-btn" id="cam-btn" data-action="camera-home" title="Back to the whole office (Esc or 0)" hidden>&#x2922; Whole office</button>
      <div class="tooltip" id="tooltip" hidden></div>
      <aside class="catalogue" id="catalogue" aria-label="Furniture" hidden>
        <header class="catalogue-head">
          <h2>Build mode</h2>
          <button class="btn small" data-action="build-done">Done</button>
        </header>
        <p class="hint">Drag furniture to move it. Click an item below to add it, then drag it into place. Drop furniture on the bin to remove it.</p>
        <div class="catalogue-items" id="catalogue-items"></div>
        <div class="bin" id="bin" aria-label="Bin: drop furniture here to remove it">&#x1F5D1; Bin</div>
        <div class="catalogue-actions">
          <button class="btn secondary small" data-action="build-reset">Default office</button>
        </div>
      </aside>
    </main>

    <footer class="hud hud-bottom">
      <span class="pill-group">
        <button class="pill" data-action="board" id="board-pill">&#x1F4CC; Corkboard</button>
        <button class="pill pill-work" data-action="work" id="work-pill" title="What every bear is doing, what's on their list and what they've done today">&#x1F4CB; Work</button>
      </span>
      <span class="hint" id="hint">Click a bear to see what it's doing, or open Work for everyone's list. Pick bears up and drop them where you want them. Scroll or double-click to zoom in.</span>
      <button class="pill pill-tray" data-action="intray" id="intray-pill">&#x1F4E5; In-tray</button>
    </footer>
  </div>

  <section class="overlay overlay-wide" id="work-overlay" aria-labelledby="work-title" hidden>
    <header class="overlay-head">
      <h2 id="work-title">Work</h2>
      <span class="muted work-usage" id="work-usage"></span>
      <button class="btn small secondary" data-cmd="resortMail" title="Pito goes through today's emails again with his current rules and hands out the work in them">Sort today's post again</button>
      <button class="btn small secondary" data-cmd="sortInbox" title="Pito puts every email still sitting in your Inbox into its folder (Needs Action, FYI, No Action Needed or Done)">Sort my Inbox</button>
      <button class="btn small secondary" data-cmd="researchNow" title="Beartholemew starts a research round now">Research now</button>
      <button class="icon-btn" data-action="close-overlay" aria-label="Close">&#x2715;</button>
    </header>
    <div class="work-body" id="work-body"><p class="muted">Loading…</p></div>
  </section>

  <section class="overlay" id="board-overlay" aria-labelledby="board-title" hidden>
    <header class="overlay-head"><h2 id="board-title">Corkboard</h2><button class="icon-btn" data-action="close-overlay" aria-label="Close">&#x2715;</button></header>
    <ol class="board-list" id="board-list"></ol>
    <p class="muted" id="board-empty">Nothing pinned yet. Handoffs and notes between bears show up here.</p>
  </section>

  <section class="overlay" id="intray-overlay" aria-labelledby="intray-title" hidden>
    <header class="overlay-head"><h2 id="intray-title">Your in-tray</h2><button class="btn small secondary" data-action="mark-all-read">Mark results read</button><button class="icon-btn" data-action="close-overlay" aria-label="Close">&#x2715;</button></header>
    <ol class="tray-list" id="tray-list"></ol>
    <p class="muted" id="tray-empty">Nothing waiting for you.</p>
  </section>

  <section class="overlay" id="datadesk-overlay" aria-labelledby="dd-title" hidden>
    <header class="overlay-head"><h2 id="dd-title">Data Desk: your tickets</h2><span class="muted dd-status" id="dd-status"></span><button class="btn small secondary" data-cmd="checkDataDesk">Check now</button><button class="icon-btn" data-action="close-overlay" aria-label="Close">&#x2715;</button></header>
    <ol class="dd-list" id="dd-list"></ol>
    <p class="muted" id="dd-empty">No open tickets assigned to you.</p>
  </section>

  <aside class="drawer" id="drawer" aria-labelledby="drawer-name" hidden>
    <header class="drawer-head">
      <canvas class="avatar" id="drawer-avatar" width="40" height="44" aria-hidden="true"></canvas>
      <div class="drawer-title"><h2 id="drawer-name"></h2><p id="drawer-role"></p></div>
      <button class="icon-btn" data-action="close" title="Close (Esc)" aria-label="Close">&#x2715;</button>
    </header>
    <div class="drawer-status">
      <span class="status-pill" id="drawer-status"></span>
      <span class="mood" id="drawer-mood"></span>
      <p class="drawer-status-text" id="drawer-status-text"></p>
    </div>
    <div class="drawer-actions">
      <button class="btn danger small" data-action="stop" id="drawer-stop" hidden>Stop</button>
      <button class="btn small" data-action="retry" id="drawer-continue" hidden>Continue</button>
      <button class="btn small" data-action="clear" id="drawer-clear" hidden>Clear</button>
      <button class="btn secondary small" data-action="open-persona">Edit persona</button>
      <button class="btn secondary small" data-action="open-notes">Open notes.md</button>
      <button class="btn secondary small" data-action="open-log">Open log</button>
    </div>
    <dl class="facts">
      <dt>Model</dt><dd id="drawer-model"></dd>
      <dt>Tokens today</dt><dd id="drawer-tokens"></dd>
      <dt>Hours</dt><dd id="drawer-shift"></dd>
    </dl>

    <section class="drawer-section">
      <h3 id="drawer-current-title">Current task</h3>
      <div id="drawer-current" class="current"></div>
    </section>

    <section class="drawer-section" id="send-section">
      <h3><label for="task-input" id="task-label">Ask or give a job</label></h3>
      <div class="reply-to" id="reply-to" hidden><span id="reply-to-text"></span><button class="link-btn" data-action="cancel-reply">Cancel reply</button></div>
      <textarea id="task-input" rows="4" placeholder="A question to ask, or a job to give. The first line becomes the title. Ctrl+Enter gives the job."></textarea>
      <div class="send-row"><span class="hint" id="send-hint"></span><button class="btn secondary" data-action="ask" id="ask-btn" title="A question: answered straight away, and a council bear checks the answer afterwards">Ask</button><button class="btn" data-action="send" id="send-btn" title="A job: the council reviews the result before it reaches your in-tray">Give a job</button></div>
    </section>

    <section class="drawer-section">
      <h3>Look</h3>
      <div class="swatches" id="fur-swatches" role="group" aria-label="Fur colour"></div>
      <div class="accessories" id="accessory-picker" role="group" aria-label="Accessory"></div>
    </section>

    <section class="drawer-section">
      <h3>Up next</h3>
      <ol class="task-list" id="drawer-queued"></ol>
    </section>

    <section class="drawer-section">
      <h3>Recent tasks</h3>
      <ol class="task-list" id="drawer-recent"></ol>
    </section>

    <section class="drawer-section">
      <h3>Log <span class="muted">(last 20)</span></h3>
      <ol class="log-list" id="drawer-log"></ol>
    </section>

    <section class="drawer-section">
      <h3>Notes <span class="muted" id="drawer-notes-size"></span></h3>
      <pre class="notes" id="drawer-notes"></pre>
    </section>
  </aside>

${scripts}
</body>
</html>`;
}
