"use client";

import dynamic from "next/dynamic";

/** A list only loads the window when it opens. */
export const CancelInvoiceDialog = dynamic(() => import("./cancel-invoice-dialog").then((module) => module.CancelInvoiceDialog), { ssr: false });
