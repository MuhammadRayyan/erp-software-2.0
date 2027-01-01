"use client";

/** Under the customer or supplier of a form: his documents could not be read (`usePartyDocuments`), with a way to ask again. */
export function NotRead({ error, retry }: { error: string | null; retry: () => void }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-danger">
      {error} <button type="button" onClick={retry} className="font-medium text-primary hover:underline">Try again</button>
    </p>
  );
}
