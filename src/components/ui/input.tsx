import * as React from "react";
import { cn } from "@/lib/cn";
import { textControl } from "./control-styles";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      className={cn(
        // block: a box narrower than the row still starts on its own line, under its label.
        "block h-9 w-full px-3 text-sm",
        textControl,
        className,
      )}
      {...props}
    />
  );
}
