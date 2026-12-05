/** Snapshot-based undo/redo with labelled steps (shown in the History panel). */
export interface Step {
  label: string;
  snapshot: string;
}

export class History {
  /** States before each change. */
  private past: Step[] = [];
  /** States after undone changes. */
  private future: Step[] = [];

  constructor(private readonly limit = 300) {}

  /** Record the state *before* a change, with what the change was. */
  push(snapshot: string, label: string): void {
    this.past.push({ snapshot, label });
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  undo(current: string): string | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push({ snapshot: current, label: prev.label });
    return prev.snapshot;
  }

  redo(current: string): string | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push({ snapshot: current, label: next.label });
    return next.snapshot;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Labels of done steps (oldest first) and undone steps (next redo first). */
  get done(): string[] {
    return this.past.map((s) => s.label);
  }

  get undone(): string[] {
    return [...this.future].reverse().map((s) => s.label);
  }
}
