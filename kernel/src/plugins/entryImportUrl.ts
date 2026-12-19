import { pathToFileURL } from 'node:url';

/**
 * The URL a plugin's entry module is imported from.
 *
 * Node keys its ESM cache by URL and never drops an entry. An uploaded
 * package lives at `<packages>/<id>/<version>`, so a package that is removed
 * and uploaded again under the same version sits at the path the process has
 * already imported: without a distinct URL the activation would run the
 * module loaded before, whatever the new package contains.
 *
 * The first content seen at a path keeps the plain file URL, so an ordinary
 * boot imports exactly what it always did. Other content at that path gets
 * the content hash as a query, which is a URL Node has not loaded yet; the
 * same content again resolves to the same URL and so to the same module.
 *
 * Only the entry module gets the query. A module the entry imports by a
 * relative path keeps its own URL and stays cached, so a package that is not
 * bundled into one entry file still needs a restart after such a re-upload.
 */
export class EntryImportUrls {
  private readonly firstContentAt = new Map<string, string>();

  urlFor(entryAbs: string, contentHash: string | undefined): string {
    const href = pathToFileURL(entryAbs).href;
    if (!contentHash) return href;
    const first = this.firstContentAt.get(entryAbs);
    if (first === undefined) {
      this.firstContentAt.set(entryAbs, contentHash);
      return href;
    }
    return first === contentHash ? href : `${href}?v=${contentHash.slice(0, 16)}`;
  }
}
