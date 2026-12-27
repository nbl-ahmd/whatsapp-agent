import { MessageCircle } from "lucide-react";
import { cn } from "cn";

/** A whole page that has one thing to say: not found, or something broke. */
export function PageMessage({ title, children, actions, className }) {
  return (
    <main className={cn("grid min-h-[70dvh] place-items-center p-6", className)}>
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <span className="grid size-11 place-items-center rounded-xl bg-primary text-primary-foreground">
          <MessageCircle className="size-5" />
        </span>
        <h1 className="mt-1 text-xl font-semibold tracking-tight text-balance">{title}</h1>
        <p className="text-sm text-muted-foreground">{children}</p>
        <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div>
      </div>
    </main>
  );
}
