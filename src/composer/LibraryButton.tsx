import { lazy, Suspense, useState } from "react";
import type { ComponentProps } from "react";

export const AssetLibraryDialog = lazy(() => import("./AssetLibraryDialog"));

export function LibraryButton({ label = "Browse library", ...options }: Omit<ComponentProps<typeof AssetLibraryDialog>, "close"> & {
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="node-input nodrag" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>{label}</button>
    {open && <Suspense fallback={<span role="status">Opening image library…</span>}>
      <AssetLibraryDialog {...options} close={() => setOpen(false)} />
    </Suspense>}
  </>;
}
