/** Types of `handCatalog.mjs`, for the tests that import it. */
export interface MutantEdit {
  find: string;
  replace: string;
  after?: string;
}
export interface Mutant extends Partial<MutantEdit> {
  id: string;
  file: string;
  edits?: MutantEdit[];
}
export declare const MUTANTS: Mutant[];
