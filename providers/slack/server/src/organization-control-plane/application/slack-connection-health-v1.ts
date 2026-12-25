/**
 * In memory only: a restart forgets the marks, and the next rejected token sets them again.
 * A reconnect keeps the state hash, so a successful install must call `clear()`.
 */
export class SlackConnectionHealthV1 {
  private readonly needs_reinstall = new Set<string>();
  private cleared = 0;

  /** Take it before the provider read: a mark from a read that began before the latest `clear()` is dropped. */
  generation(): number {
    return this.cleared;
  }

  markNeedsReinstall(stateSha256: string, generation: number = this.cleared): void {
    if (generation === this.cleared) this.needs_reinstall.add(stateSha256);
  }

  clear(): void {
    this.cleared += 1;
    this.needs_reinstall.clear();
  }

  needsReinstall(stateSha256: string | undefined): boolean {
    return stateSha256 !== undefined && this.needs_reinstall.has(stateSha256);
  }
}
