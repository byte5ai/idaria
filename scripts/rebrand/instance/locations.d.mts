/** Types of `locations.mjs`, for the tests that import it. */
export interface RowLocationColumn {
  readonly name: string;
  readonly kind: string;
  readonly from?: string;
  readonly to?: string;
}
export interface RowLocation {
  readonly table: string;
  readonly columns: readonly RowLocationColumn[];
}
export declare const NEVER_WRITTEN_TABLES: readonly string[];
export declare const ROW_LOCATIONS: readonly RowLocation[];
