import { Check } from "lucide-react";

/** One numbered step of a connection guide. Finished steps fold away but can be reopened. */
export function SetupStep({ number, title, done, optional, open = !done, children }) {
  return (
    <details open={open} className="group border-b last:border-b-0">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3.5 [&::-webkit-details-marker]:hidden">
        <span
          className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${
            done ? "bg-emerald-600 text-white" : "bg-muted text-foreground"
          }`}
        >
          {done ? <Check className="size-3.5" aria-label="Done" /> : number}
        </span>
        <span className="flex-1 text-sm font-medium">
          {title}
          {optional ? <span className="font-normal text-muted-foreground"> (optional)</span> : null}
        </span>
        <span className="text-xs text-muted-foreground group-open:hidden">Show</span>
        <span className="hidden text-xs text-muted-foreground group-open:inline">Hide</span>
      </summary>
      <div className="space-y-4 px-4 pb-5 sm:pl-13">{children}</div>
    </details>
  );
}
