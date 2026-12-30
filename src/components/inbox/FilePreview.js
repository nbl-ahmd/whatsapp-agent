import { FileText, LoaderCircle, X } from "lucide-react";
import { formatFileSize } from "@/lib/format";
import { Button } from "@/components/ui/button";

/** The photo or document about to be sent, above the box for its caption. */
export function FilePreview({ attachment, sending, onRemove }) {
  const { type, preview, filename, file } = attachment;
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-2 max-md:w-full">
      {type === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={preview} alt="The photo you are about to send" className="h-20 max-w-32 shrink-0 rounded-md object-cover" />
      ) : (
        <span className="grid size-12 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <FileText className="size-5" aria-hidden />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{type === "image" ? "Photo" : filename}</p>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          {sending ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : null}
          {sending ? "Sending…" : formatFileSize(file.size)}
        </p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="max-md:size-11"
        aria-label="Remove attachment"
        disabled={sending}
        onClick={onRemove}
      >
        <X />
      </Button>
    </div>
  );
}
