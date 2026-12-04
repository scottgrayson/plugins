/**
 * Stub fetch backend for unit tests and non-Mac CI.
 * Never touches Photos; returns null paths.
 */

import type { FetchRequest, FetchResult, MediaFetchBackend } from "./types.js";

export class StubFetchBackend implements MediaFetchBackend {
  readonly name = "stub";

  async fetchOriginal(req: FetchRequest): Promise<FetchResult> {
    return {
      uuid: req.uuid,
      path: null,
      stub: true,
      detail: `stub: skipped download for ${req.purpose}`,
    };
  }

  async deleteOriginal(_path: string): Promise<void> {
    // no-op
  }
}
