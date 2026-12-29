import { notFound } from "next/navigation";

export const metadata = { title: "Not found" };

/** An address no page has: "We couldn't find that", with the menu still there. */
export default function MissingPage() {
  notFound();
}
