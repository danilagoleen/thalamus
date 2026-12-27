/** What the window shows after the start: a board, the demo, or why the board could not be read. */
export type Start = { shown: "board" | "demo" } | { shown: "failure"; path: string; reason: string };

/**
 * The demo opens only when no board was ever chosen. A chosen board that cannot be read is named
 * together with the reason; invented tasks never take its place.
 */
export async function startWith(
  path: string | null,
  openBoard: (path: string) => Promise<string | null>,
  openDemo: () => Promise<void>,
): Promise<Start> {
  if (!path) {
    await openDemo();
    return { shown: "demo" };
  }
  const reason = await openBoard(path);
  return reason === null ? { shown: "board" } : { shown: "failure", path, reason };
}
