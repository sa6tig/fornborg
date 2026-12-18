export type Start = { mode: string; seed: number };

export type FromWorker =
  | { kind: "built"; ms: number }
  | { kind: "lines"; lines: string[] }
  | { kind: "end"; state: string; simS: number; ms: number }
  | { kind: "error"; message: string };
