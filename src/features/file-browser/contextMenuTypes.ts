import type { WorkspaceEntry } from "../../shared/types";

export type ContextMenuTarget =
  | { kind: "workspace"; path: string; x: number; y: number }
  | { kind: "entry"; entry: WorkspaceEntry; x: number; y: number }
  | { kind: "background"; x: number; y: number };