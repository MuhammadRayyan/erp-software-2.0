"use client";

import dynamic from "next/dynamic";
import { useState, type ComponentProps } from "react";
import type { DocumentEmailDialog as ComposeWindow } from "./email-compose-dialog";

const LoadedWindow = dynamic(() => import("./email-compose-dialog").then((module) => module.DocumentEmailDialog), { ssr: false });

/** The email window loads when it is first opened. After that it stays, so what is written survives closing it. */
export function DocumentEmailDialog(props: ComponentProps<typeof ComposeWindow>) {
  const [opened, setOpened] = useState(props.open);
  if (props.open && !opened) setOpened(true);
  return opened ? <LoadedWindow {...props} /> : null;
}
