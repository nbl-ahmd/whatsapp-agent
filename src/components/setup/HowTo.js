import { ExternalLink } from "lucide-react";
import { GUIDES } from "@/config/setupGuide";

/** Text where **stars** mark the words to look for on the other site. */
function Marked({ children }) {
  return children.split("**").map((part, index) =>
    index % 2 ? (
      <span key={index} className="font-medium text-foreground">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

/** Steps for one key, folded away until someone needs them. */
export function HowTo({ id, open = false }) {
  const guide = GUIDES[id];
  return (
    <details open={open} className="rounded-lg border bg-muted/30 px-3 py-2.5">
      <summary className="cursor-pointer text-sm font-medium">{guide.title}</summary>
      <div className="mt-3 space-y-3 pb-1 text-sm text-muted-foreground">
        <a
          href={guide.link.href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
        >
          {guide.link.label} <ExternalLink className="size-3" aria-label="(opens in a new tab)" />
        </a>
        <ol className="list-decimal space-y-1.5 pl-5">
          {guide.steps.map((step) => (
            <li key={step} className="break-words">
              <Marked>{step}</Marked>
            </li>
          ))}
        </ol>
        {guide.note ? <p>{guide.note}</p> : null}
        {guide.problem ? <p>{guide.problem}</p> : null}
      </div>
    </details>
  );
}
