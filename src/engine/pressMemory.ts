/**
 * What the first press of a run of clicks hit. A click on a task frames its tree, so the map moves
 * under the pointer: the second click of a double click must not ask again what lies there.
 * `count` is the click count of the system (`MouseEvent.detail`), so the system's own double-click
 * speed and distance hold, and a single click waits for nothing.
 */
export function pressMemory() {
  let task: string | null = null;
  let first = true;
  return {
    /** A press begins: the first of a run forgets the task of the run before. */
    press(count: number) {
      first = count <= 1;
      if (first) task = null;
    },
    /** This press repeats a click that hit a task: it selects nothing and leaves the camera alone. */
    repeats: () => !first && task !== null,
    /** What a click hit; only the first of a run counts. */
    hit(id: string | null) {
      if (first) task = id;
    },
    /** The press became a drag: no click, nothing to open. */
    drag() {
      task = null;
    },
    /** The task a double click opens. */
    opens: () => task,
  };
}
