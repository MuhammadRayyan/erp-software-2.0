"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { forgetKeptText } from "@/lib/kept-text";
import { authClient } from "@/core/auth/auth-client";

export function LogoutClient() {
  const router = useRouter();
  useEffect(() => {
    // Signed out on purpose: nothing typed stays behind for whoever sits here next.
    forgetKeptText();
    void authClient.signOut({ fetchOptions: { onSuccess: () => { router.replace("/login"); router.refresh(); } } });
  }, [router]);
  return (
    <main className="grid min-h-dvh place-items-center">
      <div className="flex items-center gap-3 text-muted-foreground"><LoaderCircle className="size-4 animate-spin" /> Signing out…</div>
    </main>
  );
}
