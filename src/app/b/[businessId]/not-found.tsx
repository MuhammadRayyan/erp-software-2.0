"use client";

import Link from "@/components/ui/link";
import { useParams } from "next/navigation";
import { SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Shown inside the business shell when a record or page under /b/[businessId] doesn't exist. */
export default function BusinessNotFound() {
  const { businessId } = useParams<{ businessId: string }>();
  return (
    <div className="grid min-h-[60dvh] place-items-center p-6">
      <div className="max-w-md text-center">
        <SearchX className="mx-auto size-8 text-muted-foreground" />
        <h1 className="mt-4 page-title">We couldn&apos;t find that</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          It may have been deleted, or the link may be wrong. Nothing was changed.
        </p>
        <Button asChild className="mt-5">
          <Link href={`/b/${businessId}/overview`}>Go to overview</Link>
        </Button>
      </div>
    </div>
  );
}
