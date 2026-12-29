"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

/** Back to where the person came from; to `href` in a tab that was opened here. */
export function GoBackButton({ href, className }: { href: string; className?: string }) {
  const router = useRouter();
  return <Button className={className} onClick={() => (window.history.length > 1 ? router.back() : router.push(href))}>Go back</Button>;
}
