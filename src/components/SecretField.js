"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui";

/**
 * A write-only value. The API reports only whether something is stored, so a
 * blank field always means "keep what is there".
 */
export function SecretField({ id, label, hint, stored, value, onChange, disabled, onClear, action, warning }) {
  return (
    <div className="space-y-1.5">
      <div className="flex min-h-5.5 items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <span className="flex items-center gap-2">
          {stored && onClear && !disabled ? (
            <button
              type="button"
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              onClick={onClear}
            >
              Remove
            </button>
          ) : null}
          {stored ? <StatusBadge tone="green">Saved</StatusBadge> : null}
        </span>
      </div>
      <div className="flex gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value)}
          placeholder={stored ? "Saved. Leave blank to keep it" : "Paste here"}
          disabled={disabled}
        />
        {action}
      </div>
      {warning ? (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
          {warning}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
