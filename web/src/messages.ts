/// `speed`: simulated seconds per real second; 0 or less = as fast as possible.
export type Start = { mode: string; seed: number; speed: number };

export type FromWorker =
  | { kind: "built"; ms: number }
  | { kind: "lines"; lines: string[] }
  | { kind: "end"; state: string; simS: number; ms: number }
  | { kind: "error"; message: string };
