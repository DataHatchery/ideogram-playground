export type RunLog = {
  id: string;
  flowId?: string;
  title: string;
  outcome: string;
  date: string;
  durationMs?: number;
  nodes?: { label: string; status: string; message?: string }[];
};
const key = "ideogram-playground.runs.v1";

export function readRunHistory(): RunLog[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is RunLog => item && typeof item.id === "string" &&
      typeof item.title === "string" && typeof item.outcome === "string" && typeof item.date === "string" &&
      Number.isFinite(Date.parse(item.date)))
      .slice(0, 30);
  } catch { return []; }
}

export function appendRun(entry: RunLog) {
  const entries = [entry, ...readRunHistory()].slice(0, 30);
  writeRunHistory(entries);
  return entries;
}

export function writeRunHistory(entries: RunLog[]) {
  try { localStorage.setItem(key, JSON.stringify(entries)); } catch { /* Storage may be full or disabled. */ }
}
