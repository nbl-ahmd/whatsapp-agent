import { OPERATOR } from "@/config/operator";

export function ContactEmail() {
  return (
    <a href={`mailto:${OPERATOR.email}`} className="break-all">
      {OPERATOR.email}
    </a>
  );
}

export function Updated() {
  return <p className="text-sm text-muted-foreground">Last updated {OPERATOR.updated}</p>;
}
