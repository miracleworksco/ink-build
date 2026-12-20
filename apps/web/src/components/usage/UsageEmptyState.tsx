import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { Button } from "../ui/button";

export function UsageEmptyState({ limits = false }: { limits?: boolean }) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card/40 p-4">
      <div className="text-sm">
        <h2 className="font-medium">
          {limits ? <T>No subscription limits reported</T> : <T>No activity in this window.</T>}
        </h2>
        <p className="text-muted-foreground">
          <T>Connect a provider to see its usage and available limits.</T>
        </p>
      </div>
      <Button size="sm" variant="outline" render={<Link to="/settings/providers" />}>
        <T>Configure providers</T>
      </Button>
    </section>
  );
}
