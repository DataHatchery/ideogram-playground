import { useEffect, useState } from "react";
import { object } from "./workflow-schema";
import { workspaceImageExtension } from "./media-formats";
import { readReplaySettings, type ReplaySettings, type RunState } from "./graph";

export type SavedImage = { path: string; name: string; source: "upload" | "generation"; favorite?: true; replay?: ReplaySettings };
type Collection = { id: string; name: string; images: string[]; parentId?: string; pinned?: true };
type Character = { id: string; name: string; image: string; mask?: string };
type ImageLibrary = { images: SavedImage[]; collections: Collection[]; characters: Character[] };
const storageKey = "ideogram-playground.image-library.v1";
const empty: ImageLibrary = { images: [], collections: [], characters: [] };
const listeners = new Set<() => void>();

const imagePath = new RegExp(`^/api/composer/assets/[a-f\\d]{64}\\.(?:${workspaceImageExtension})$`);
export const isWorkspaceImage = (path: unknown): path is string => typeof path === "string" && imagePath.test(path);

function readLibrary(): ImageLibrary {
  try {
    const raw = object(JSON.parse(localStorage.getItem(storageKey) ?? "{}"));
    const records = (value: unknown) => Array.isArray(value) ? value.map(object) : [];
    const images: SavedImage[] = records(raw.images).flatMap(({ path, name, source, favorite, replay }) =>
      isWorkspaceImage(path) && typeof name === "string" && (source === "upload" || source === "generation")
        ? [{ path, name, source, replay: readReplaySettings(replay), ...(favorite === true && { favorite: true as const }) }] : []);
    const collections = records(raw.collections).flatMap(({ id, name, images, parentId, pinned }) =>
      typeof id === "string" && typeof name === "string" && Array.isArray(images)
        ? [{ id, name, images: images.filter(isWorkspaceImage),
          ...(typeof parentId === "string" && { parentId }), ...(pinned === true && { pinned: true as const }) }] : []);
    const characters = records(raw.characters).flatMap(({ id, name, image, mask }) =>
      typeof id === "string" && typeof name === "string" && isWorkspaceImage(image)
        ? [{ id, name, image, ...(isWorkspaceImage(mask) && { mask }) }] : []);
    return { images, collections, characters };
  } catch { return empty; }
}

function updateLibrary(update: (library: ImageLibrary) => ImageLibrary) {
  const previous = readLibrary();
  const next = update(previous);
  if (previous === next) return;
  localStorage.setItem(storageKey, JSON.stringify(next));
  for (const notify of listeners) notify();
}

export function useImageLibrary() {
  const [library, setLibrary] = useState(readLibrary);
  useEffect(() => {
    const refresh = () => setLibrary(readLibrary());
    const changed = (event: StorageEvent) => { if (event.key === storageKey || event.key === null) refresh(); };
    listeners.add(refresh);
    window.addEventListener("storage", changed);
    refresh();
    return () => { listeners.delete(refresh); window.removeEventListener("storage", changed); };
  }, []);
  return library;
}

function addImages(images: SavedImage[]) {
  if (!images.length) return;
  try {
    updateLibrary((library) => {
      const known = new Set(library.images.map(({ path }) => path));
      const added = images.filter(({ path }) => {
        if (known.has(path)) return false;
        known.add(path);
        return true;
      });
      const replayByPath = new Map(images.filter((item) => item.replay).map((item) => [item.path, item.replay]));
      const existing = library.images.map((item) => !item.replay && replayByPath.has(item.path)
        ? { ...item, replay: replayByPath.get(item.path) } : item);
      return added.length || existing.some((item, index) => item !== library.images[index])
        ? { ...library, images: [...added, ...existing] } : library;
    });
  } catch { /* Asset uploads and runs remain available if browser storage is full. */ }
}

export function recordImageUpload(path: string, name: string) {
  if (isWorkspaceImage(path)) addImages([{ path, name: name.slice(0, 160), source: "upload" }]);
}

export function recordGeneratedImages(results: Record<string, Record<string, RunState>>) {
  const images: SavedImage[] = [];
  for (const flow of Object.values(results)) {
    for (const state of Object.values(flow)) {
      if (state.status !== "done" || !state.ports) continue;
      const values = Array.isArray(state.value) ? state.value : [state.value];
      for (const path of values) if (isWorkspaceImage(path)) images.push({
        path, name: state.prompt?.trim() || "Generated image", source: "generation",
        replay: state.replay && JSON.stringify(state.replay).length <= 250_000 ? state.replay : undefined,
      });
    }
  }
  addImages(images);
}

export function recordStudioResult(path: string, name: string, replay: ReplaySettings) {
  if (isWorkspaceImage(path)) addImages([{ path, name, source: "generation", replay }]);
}

export function toggleFavorite(path: string) {
  updateLibrary((library) => ({ ...library, images: library.images.map((image) =>
    image.path === path ? { ...image, favorite: image.favorite ? undefined : true } : image) }));
}

export function saveCollection(name: string, images: string[], id: string = crypto.randomUUID(), parentId?: string) {
  updateLibrary((library) => {
    const existing = library.collections.find((item) => item.id === id);
    const collection = { ...existing, id, name, parentId: existing?.parentId ?? parentId,
      images: [...new Set([...(existing?.images ?? []), ...images])] };
    return { ...library, collections: existing ? library.collections.map((item) => item.id === id ? collection : item)
      : [...library.collections, collection] };
  });
}

export function removeFromCollection(id: string, images: string[]) {
  const paths = new Set(images);
  updateLibrary((library) => ({ ...library, collections: library.collections.map((item) =>
    item.id === id ? { ...item, images: item.images.filter((path) => !paths.has(path)) } : item) }));
}

export function collectionMoveTargets(collections: Collection[], id: string) {
  const branch = new Set<string>();
  function depthOfBranch(parent: string): number {
    if (branch.has(parent)) return 0;
    branch.add(parent);
    return 1 + Math.max(0, ...collections.filter((item) => item.parentId === parent).map((item) => depthOfBranch(item.id)));
  }
  const depth = depthOfBranch(id);
  const byId = new Map(collections.map((item) => [item.id, item]));
  return collections.filter((item) => {
    let parent: Collection | undefined = item;
    const ancestors = new Set<string>();
    while (parent) {
      if (branch.has(parent.id) || ancestors.has(parent.id)) return false;
      ancestors.add(parent.id);
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
    return ancestors.size + depth <= 10;
  });
}

export function moveCollection(id: string, parentId?: string) {
  updateLibrary((library) => {
    if (parentId && !collectionMoveTargets(library.collections, id).some((item) => item.id === parentId)) return library;
    return { ...library, collections: library.collections.map((item) => item.id === id ? { ...item, parentId } : item) };
  });
}

export function removeCollection(id: string) {
  updateLibrary((library) => {
    const parent = library.collections.find((item) => item.id === id)?.parentId;
    return { ...library, collections: library.collections.filter((item) => item.id !== id).map((item) =>
      item.parentId === id ? { ...item, parentId: parent } : item) };
  });
}

export function pinCollection(id: string) {
  updateLibrary((library) => ({ ...library, collections: library.collections.map((item) =>
    item.id === id ? { ...item, pinned: item.pinned ? undefined : true } : item) }));
}

export function saveCharacter(character: Character) {
  updateLibrary((library) => ({
    ...library, characters: [...library.characters.filter((item) => item.id !== character.id), character],
  }));
}

export function removeCharacter(id: string) {
  updateLibrary((library) => ({ ...library, characters: library.characters.filter((item) => item.id !== id) }));
}
