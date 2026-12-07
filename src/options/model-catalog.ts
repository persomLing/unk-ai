type CatalogEntry = { id: string };

/** The fetched service catalog stays intact across library edits so a removed
 * model becomes addable again without re-fetching. */
export function createModelCatalog<T extends CatalogEntry>({ getLibrary }: { getLibrary: () => readonly CatalogEntry[] }) {
  let catalog: readonly T[] = [];
  return Object.freeze({
    set(all: readonly T[]) { catalog = Array.isArray(all) ? all : []; },
    clear() { catalog = []; },
    available() { return catalog.filter((model) => !getLibrary().some((profile) => profile.id === model.id)); },
  });
}