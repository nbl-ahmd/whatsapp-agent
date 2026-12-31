"use client";

import { useState } from "react";
import { AI_SERVICES } from "@/config/setupGuide";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const SAME = "same";
const ANOTHER = "another";

/**
 * Choose an AI model from a list, so a spelling mistake cannot stop the AI.
 * A name can still be typed for a model that is newer than the list. Give it a
 * `key` of the service, so changing the service starts afresh.
 *
 * @param {string} [emptyLabel] Offers "no choice" under this name, saved as "".
 */
export function ModelSelect({ id, service, value, onChange, disabled, emptyLabel }) {
  const { label, model: suggested, models = [] } = AI_SERVICES[service];
  const listed = models.some((entry) => entry.id === value);
  const [typing, setTyping] = useState(false);
  const another = typing || (value ? !listed : !emptyLabel);

  const nameBox = (props) => (
    <Input
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder="The model's exact name, from your provider's list"
      disabled={disabled}
      {...props}
    />
  );
  if (!models.length) return nameBox({ id, required: !emptyLabel, ...(emptyLabel ? { placeholder: emptyLabel } : {}) });

  const choose = (next) => {
    setTyping(next === ANOTHER);
    onChange(next === ANOTHER || next === SAME ? "" : next);
  };
  const free = models.filter((entry) => !entry.paid);
  const paid = models.filter((entry) => entry.paid);
  const items = (entries) =>
    entries.map((entry) => (
      <SelectItem key={entry.id} value={entry.id}>
        {entry.name}
        {entry.id === suggested ? " (suggested)" : ""}
      </SelectItem>
    ));

  return (
    <div className="space-y-2">
      <Select value={another ? ANOTHER : value || SAME} onValueChange={choose} disabled={disabled}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {emptyLabel ? <SelectItem value={SAME}>{emptyLabel}</SelectItem> : null}
          {free.length ? (
            <SelectGroup>
              <SelectLabel>Works with free and paid keys</SelectLabel>
              {items(free)}
            </SelectGroup>
          ) : null}
          {paid.length ? (
            <SelectGroup>
              <SelectLabel>Needs billing turned on at {label}</SelectLabel>
              {items(paid)}
            </SelectGroup>
          ) : null}
          <SelectItem value={ANOTHER}>Another model…</SelectItem>
        </SelectContent>
      </Select>
      {another ? nameBox({ id: `${id}-name`, required: true, "aria-label": "Model name" }) : null}
    </div>
  );
}
