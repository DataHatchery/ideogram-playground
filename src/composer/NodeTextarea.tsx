import { useLayoutEffect, useState, type ComponentProps } from "react";

type Props = Omit<ComponentProps<"textarea">, "value"> & { value: string };

export function NodeTextarea({ value, onChange, ...props }: Props) {
  const [draft, setDraft] = useState(value);
  useLayoutEffect(() => { setDraft(value); }, [value]);
  return <textarea {...props} value={draft} onChange={(event) => {
    setDraft(event.currentTarget.value);
    onChange?.(event);
  }} />;
}
