/**
 * The browser's one workbook. The engine itself (cells, the dependency graph, recalculation) lives in the shared
 * package since 2026-12-04, so the server computes the same values from the same board.
 */
import { Workbook } from "@foundation/protocol";

export {
  FILE_PREFIX,
  IMG_PREFIX,
  Workbook,
  cellKey,
  isLinkRaw,
  normalizeName,
  parseFileRaw,
  parseImageRaw,
  type Cell,
  type CellKey,
  type NameResolver,
  type Precedent,
  type TableData,
} from "@foundation/protocol";

/** the single app-wide workbook */
export const workbook = new Workbook();
