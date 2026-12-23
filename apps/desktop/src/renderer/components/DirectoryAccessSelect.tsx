import type { TrustedDirectoryAccess } from "@promi/protocol";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select.js";

export function directoryAccessLabel(access: TrustedDirectoryAccess): string {
  return access === "read" ? "Can view" : "Can edit";
}

export function DirectoryAccessSelect({
  value,
  onChange,
  label,
}: {
  value: TrustedDirectoryAccess;
  onChange: (access: TrustedDirectoryAccess) => void;
  label: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(access) => {
        if (access === "read" || access === "read-write") onChange(access);
      }}
    >
      <SelectTrigger className="directory-access-select" aria-label={label}>
        <SelectValue>{directoryAccessLabel(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value="read">Can view</SelectItem>
        <SelectItem value="read-write">Can edit</SelectItem>
      </SelectContent>
    </Select>
  );
}
