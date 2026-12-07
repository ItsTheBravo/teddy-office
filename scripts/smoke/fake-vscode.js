// A small stand-in for the 'vscode' module: just enough API surface for Teddy Office to run in plain Node.
// Used only by scripts/smoke/smoke.js. It is not a full or faithful copy of the VS Code API.
const path = require('path');
const fs = require('fs');

class EventEmitter {
  constructor() {
    this.listeners = new Set();
    this.event = (fn) => {
      this.listeners.add(fn);
      return { dispose: () => this.listeners.delete(fn) };
    };
  }
  fire(e) {
    for (const l of [...this.listeners]) l(e);
  }
  dispose() {
    this.listeners.clear();
  }
}

class CancellationTokenSource {
  constructor() {
    this._em = new EventEmitter();
    const token = { isCancellationRequested: false };
    // Like VS Code's token: listening to an already-cancelled token fires straight away.
    token.onCancellationRequested = (fn) => {
      if (token.isCancellationRequested) {
        const handle = setTimeout(fn, 0);
        return { dispose: () => clearTimeout(handle) };
      }
      return this._em.event(fn);
    };
    this.token = token;
  }
  cancel() {
    if (!this.token.isCancellationRequested) {
      this.token.isCancellationRequested = true;
      this._em.fire();
    }
  }
  dispose() {}
}

class Uri {
  constructor(fsPath) {
    this.fsPath = fsPath;
    this.scheme = 'file';
    this.path = fsPath.replace(/\\/g, '/');
  }
  static file(p) {
    return new Uri(path.resolve(p));
  }
  static joinPath(base, ...parts) {
    return new Uri(path.join(base.fsPath, ...parts));
  }
  toString() {
    return 'file:///' + this.path;
  }
}

class RelativePattern {
  constructor(base, pattern) {
    this.baseFsPath = typeof base === 'string' ? base : base.uri ? base.uri.fsPath : base.fsPath;
    this.pattern = pattern;
  }
}

class LanguageModelTextPart {
  constructor(value) {
    this.value = value;
  }
}
class LanguageModelToolCallPart {
  constructor(callId, name, input) {
    this.callId = callId;
    this.name = name;
    this.input = input;
  }
}
class LanguageModelToolResultPart {
  constructor(callId, content) {
    this.callId = callId;
    this.content = content;
  }
}
class LanguageModelChatMessage {
  constructor(role, content) {
    this.role = role;
    this.content = typeof content === 'string' ? [new LanguageModelTextPart(content)] : content;
  }
  static User(content) {
    return new LanguageModelChatMessage(1, content);
  }
  static Assistant(content) {
    return new LanguageModelChatMessage(2, content);
  }
}
class LanguageModelError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
  static NoPermissions(message) {
    return new LanguageModelError(message || 'no permissions', 'NoPermissions');
  }
  static Blocked(message) {
    return new LanguageModelError(message || 'blocked', 'Blocked');
  }
  static NotFound(message) {
    return new LanguageModelError(message || 'not found', 'NotFound');
  }
}

function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if ('.+^${}()|[]\\'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp('^' + re + '$');
}

function walk(dir, base, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

function create(packageJson) {
  const defaults = {};
  for (const [key, spec] of Object.entries(packageJson.contributes.configuration.properties)) {
    defaults[key] = spec.default;
  }
  const state = {
    folders: [],
    config: {},
    messages: [],
    choices: [],
    panels: [],
    shown: [],
    docs: [],
    commands: new Map(),
    models: [],
    watchers: [],
    access: undefined,
    quickPicks: [],
    inputs: [],
    opened: [],
  };
  const configChanged = new EventEmitter();
  const modelsChanged = new EventEmitter();
  const accessChanged = new EventEmitter();

  const say = (kind) => async (message, ...items) => {
    state.messages.push([kind, message]);
    const choice = state.choices.length ? state.choices.shift() : undefined;
    return typeof choice === 'function' ? choice(message, items) : choice;
  };

  const vscode = {
    Uri,
    EventEmitter,
    CancellationTokenSource,
    RelativePattern,
    LanguageModelTextPart,
    LanguageModelToolCallPart,
    LanguageModelToolResultPart,
    LanguageModelChatMessage,
    LanguageModelError,
    LanguageModelChatToolMode: { Auto: 1, Required: 2 },
    ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    LanguageModelChatMessageRole: { User: 1, Assistant: 2 },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    env: {
      openExternal: async (uri) => {
        state.opened.push(uri.fsPath || String(uri));
        return true;
      },
    },
    window: {
      createOutputChannel: (name) => ({
        name,
        lines: (state.outputLines = []),
        info(m) { this.lines.push('INFO ' + m); },
        warn(m) { this.lines.push('WARN ' + m); },
        error(m) { this.lines.push('ERROR ' + m); },
        show() {},
        dispose() {},
      }),
      createStatusBarItem: () => (state.statusItem = { text: '', tooltip: '', command: '', visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} }),
      showInformationMessage: say('info'),
      showWarningMessage: say('warn'),
      showErrorMessage: say('error'),
      createWebviewPanel: () => {
        const panel = new FakePanel();
        state.panels.push(panel);
        return panel;
      },
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      showTextDocument: async (doc) => {
        state.shown.push(doc);
      },
      showQuickPick: async (items) => {
        const pick = state.quickPicks.shift();
        const list = await items;
        return typeof pick === 'function' ? pick(list) : list[0];
      },
      showInputBox: async () => state.inputs.shift(),
      withProgress: async (_options, task) => task({ report() {} }, new CancellationTokenSource().token),
    },
    workspace: {
      get workspaceFolders() {
        return state.folders;
      },
      getConfiguration: (section) => ({
        get: (key, fallback) => {
          const full = `${section}.${key}`;
          if (full in state.config) return state.config[full];
          return full in defaults ? defaults[full] : fallback;
        },
        inspect: (key) => ({ workspaceValue: state.config[`${section}.${key}`] }),
        update: async (key, value) => {
          const full = `${section}.${key}`;
          state.config[full] = value;
          configChanged.fire({ affectsConfiguration: (s) => full === s || full.startsWith(s + '.') || s.startsWith(full + '.') });
        },
      }),
      onDidChangeConfiguration: configChanged.event,
      createFileSystemWatcher: () => {
        const w = { change: new EventEmitter(), create: new EventEmitter(), del: new EventEmitter(), dispose() {} };
        w.onDidChange = w.change.event;
        w.onDidCreate = w.create.event;
        w.onDidDelete = w.del.event;
        state.watchers.push(w);
        return w;
      },
      findFiles: async (pattern, _exclude, max) => {
        const re = globToRegex(pattern.pattern);
        return walk(pattern.baseFsPath, pattern.baseFsPath, [])
          .filter((p) => re.test(p))
          .slice(0, max)
          .map((p) => Uri.file(path.join(pattern.baseFsPath, p)));
      },
      asRelativePath: (uri) => path.relative(state.folders[0].uri.fsPath, uri.fsPath).replace(/\\/g, '/'),
      fs: {
        stat: async (uri) => fs.promises.stat(uri.fsPath),
        createDirectory: async (uri) => fs.promises.mkdir(uri.fsPath, { recursive: true }),
        writeFile: async (uri, data) => fs.promises.writeFile(uri.fsPath, data),
      },
      openTextDocument: async (arg) => {
        state.docs.push(arg);
        return { arg };
      },
    },
    commands: {
      registerCommand: (id, fn) => {
        state.commands.set(id, fn);
        return { dispose: () => state.commands.delete(id) };
      },
      executeCommand: async (id, ...args) => {
        const fn = state.commands.get(id);
        if (!fn) throw new Error('No command ' + id);
        return fn(...args);
      },
    },
    lm: {
      selectChatModels: async (selector) => state.models.filter((m) => !selector || !selector.vendor || m.vendor === selector.vendor),
      onDidChangeChatModels: modelsChanged.event,
    },
  };

  class FakePanel {
    constructor() {
      this.posted = [];
      this.received = new EventEmitter();
      this.disposed = new EventEmitter();
      const self = this;
      this.webview = {
        options: {},
        html: '',
        cspSource: 'vscode-webview:',
        asWebviewUri: (u) => u,
        postMessage: async (m) => {
          self.posted.push(m);
          return true;
        },
        onDidReceiveMessage: this.received.event,
      };
      this.onDidDispose = this.disposed.event;
    }
    reveal() {}
    dispose() {
      this.disposed.fire();
    }
    send(message) {
      this.received.fire(message);
    }
  }

  const context = {
    subscriptions: [],
    extensionMode: 1,
    extensionUri: Uri.file(path.resolve(__dirname, '..')),
    languageModelAccessInformation: {
      onDidChange: accessChanged.event,
      canSendRequest: () => state.access,
    },
  };

  return { vscode, state, context, configChanged, modelsChanged, accessChanged, Uri, FakePanel };
}

module.exports = { create, LanguageModelTextPart, LanguageModelToolCallPart, LanguageModelError };
