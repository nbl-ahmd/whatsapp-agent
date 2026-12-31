"use client";

import { LIMIT_NAMES } from "@/config/plans";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function Field({ id, label, hint, children, className }) {
  return (
    <div className={`space-y-1.5 ${className ?? ""}`}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function Choice({ id, value, onChange, options }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(options).map(([key, label]) => (
          <SelectItem key={key} value={key}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** One number for each limit. Values are text while typing; blank is up to the caller. */
export function LimitFields({ prefix, values, onChange, placeholders = {}, pattern = "[0-9]*" }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Object.entries(LIMIT_NAMES).map(([key, label]) => (
        <Field key={key} id={`${prefix}-${key}`} label={label}>
          <Input
            id={`${prefix}-${key}`}
            inputMode="numeric"
            pattern={pattern}
            title="A whole number"
            value={values[key] ?? ""}
            placeholder={placeholders[key]}
            onChange={(event) => onChange({ ...values, [key]: event.target.value })}
          />
        </Field>
      ))}
    </div>
  );
}
