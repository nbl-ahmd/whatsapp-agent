import { Button } from "@/components/ui/button";

/** Our own team works in the client's account, so the technical steps are always one press away. */
export function FullStepsToggle({ open, onToggle }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3">
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
        {open ? "These are the technical steps. We do them for you." : "The technical steps are for our team."}
      </p>
      <Button variant="outline" size="sm" aria-expanded={open} onClick={onToggle}>
        {open ? "Hide the technical steps" : "Show the technical steps"}
      </Button>
    </div>
  );
}

/** Says that a connection is our job, where the technical steps would otherwise be. */
export function WeDoThisNote({ title, body, children }) {
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <div className="space-y-1">
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{body}</p>
      </div>
      {children}
    </div>
  );
}
