import type { ExtractionRecord, ExtractionStore, ExtractionSummary, PredictionModel } from "./types"

interface KeyValueStore {
  getString(key: string): string | undefined
  set(key: string, value: string): void
  delete(key: string): void
}
/** Legacy MMKV store. New shots/models live in the native host; this also keeps dev simulations. */
export class ExtractionStorage implements ExtractionStore {
  constructor(private readonly storage: KeyValueStore) {}
  saveShot(record: ExtractionRecord) {
    this.writeShot(record)
  }
  deleteShot(id: string) {
    // Remove the index entry first so a partial old checkpoint cannot reappear in history.
    this.storage.set(
      "espr.extraction.index.v1",
      JSON.stringify(this.ids().filter((value) => value !== id)),
    )
    this.storage.delete(`espr.extraction.summary.v1.${id}`)
    this.storage.delete(`espr.extraction.shot.v1.${id}`)
  }
  loadModel(key: string): PredictionModel | undefined {
    const raw = this.storage.getString(`espr.extraction.model.v1.${key}`)
    try {
      return raw ? JSON.parse(raw) : undefined
    } catch {
      return undefined
    }
  }
  private ids(): string[] {
    try {
      const ids = JSON.parse(this.storage.getString("espr.extraction.index.v1") ?? "[]")
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []
    } catch {
      return []
    }
  }
  private writeShot(record: ExtractionRecord) {
    this.storage.set(`espr.extraction.shot.v1.${record.summary.id}`, JSON.stringify(record))
    this.storage.set(
      `espr.extraction.summary.v1.${record.summary.id}`,
      JSON.stringify(record.summary),
    )
    const ids = this.ids()
    if (!ids.includes(record.summary.id))
      this.storage.set("espr.extraction.index.v1", JSON.stringify([record.summary.id, ...ids]))
  }
  listShots(): ExtractionSummary[] {
    return this.ids().flatMap((id) => {
      try {
        const raw = this.storage.getString(`espr.extraction.summary.v1.${id}`)
        if (raw) return [JSON.parse(raw) as ExtractionSummary]
        const record = this.loadShot(id)
        return record ? [record.summary] : []
      } catch {
        return []
      }
    })
  }
  loadShot(id: string): ExtractionRecord | undefined {
    if (!this.ids().includes(id)) return undefined
    try {
      const raw = this.storage.getString(`espr.extraction.shot.v1.${id}`)
      return raw ? JSON.parse(raw) : undefined
    } catch {
      return undefined
    }
  }
  recoverInterrupted() {
    for (const summary of this.listShots()) {
      if (["completed", "fault"].includes(summary.phase)) continue
      const record = this.loadShot(summary.id)
      if (!record) continue
      record.summary.phase = "fault"
      record.summary.reason = "interrupted"
      record.summary.learningApplied = false
      record.events.push({
        type: "processRestarted:physicalOutcomeUnknown",
        elapsedMs: record.summary.durationMs,
      })
      this.writeShot(record)
    }
  }
}
