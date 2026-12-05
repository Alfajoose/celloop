// Command registry: every menu item, toolbar button and keyboard shortcut runs
// a named command. Shortcuts default to the common animation-tool assignments
// and can be changed in Edit > Keyboard Shortcuts (saved per user).

export interface Command {
  id: string;
  label: string;
  category: string;
  /** Default shortcut, e.g. "Ctrl+Shift+V", "F6", "Space". Ctrl means Cmd on macOS. */
  shortcut?: string;
  run: () => void;
  enabled?: () => boolean;
  checked?: () => boolean;
  /** Fire even while typing in a text field. */
  global?: boolean;
}

const STORE = 'celloop.shortcuts.v1';
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

const CODE_KEYS: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Equal: '=',
  Minus: '-',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Space: 'Space',
  NumpadAdd: '+',
  NumpadSubtract: '-',
  NumpadEnter: 'Enter',
};

/** Normalised shortcut string for a key event, e.g. "Ctrl+Shift+Z". */
export function eventShortcut(e: KeyboardEvent): string | null {
  let key: string;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^Numpad\d$/.test(e.code)) key = e.code.slice(6);
  else if (CODE_KEYS[e.code]) key = CODE_KEYS[e.code];
  else if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;
  else key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  const mods: string[] = [];
  if (isMac ? e.metaKey : e.ctrlKey) mods.push('Ctrl');
  if (isMac && e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, key].join('+');
}

/** Shortcut as shown in menus (Cmd/Option on macOS). */
export function displayShortcut(s: string | undefined): string {
  if (!s) return '';
  if (!isMac) return s;
  return s.replace(/\bCtrl\b/g, '⌘').replace(/\bAlt\b/g, '⌥').replace(/\bShift\b/g, '⇧').replace(/\bControl\b/g, '⌃').replace(/\+/g, '');
}

export class Commands {
  private readonly map = new Map<string, Command>();
  private overrides: Record<string, string | null> = {};
  private onChange: (() => void)[] = [];

  constructor() {
    try {
      this.overrides = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, string | null>;
    } catch {
      this.overrides = {};
    }
  }

  register(list: Command[]): void {
    for (const c of list) this.map.set(c.id, c);
  }

  get(id: string): Command | undefined {
    return this.map.get(id);
  }

  all(): Command[] {
    return [...this.map.values()];
  }

  shortcut(id: string): string | undefined {
    const o = this.overrides[id];
    if (o === null) return undefined;
    return o ?? this.map.get(id)?.shortcut;
  }

  isCustom(id: string): boolean {
    return id in this.overrides;
  }

  /** Commands currently bound to a shortcut. */
  boundTo(shortcut: string): Command[] {
    return this.all().filter((c) => this.shortcut(c.id) === shortcut);
  }

  setShortcut(id: string, shortcut: string | null): void {
    if (shortcut === (this.map.get(id)?.shortcut ?? null)) delete this.overrides[id];
    else this.overrides[id] = shortcut;
    this.save();
  }

  resetAll(): void {
    this.overrides = {};
    this.save();
  }

  watch(fn: () => void): void {
    this.onChange.push(fn);
  }

  private save(): void {
    localStorage.setItem(STORE, JSON.stringify(this.overrides));
    this.onChange.forEach((fn) => fn());
  }

  run(id: string): void {
    const c = this.map.get(id);
    if (c && (!c.enabled || c.enabled())) c.run();
  }

  /** Run the command bound to this key event. Returns true when handled. */
  handleKey(e: KeyboardEvent, typing: boolean): boolean {
    const s = eventShortcut(e);
    if (!s) return false;
    for (const c of this.boundTo(s)) {
      if (typing && !c.global) continue;
      if (c.enabled && !c.enabled()) continue;
      c.run();
      return true;
    }
    return false;
  }
}
