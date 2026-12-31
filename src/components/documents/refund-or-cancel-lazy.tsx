"use client";

import dynamic from "next/dynamic";

/** The window works out a note as it is typed; a list only loads that when it opens. */
export const RefundOrCancelDialog = dynamic(() => import("./refund-or-cancel-dialog").then((module) => module.RefundOrCancelDialog), { ssr: false });
