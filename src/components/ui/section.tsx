import type { ReactNode } from "react";

/**
 * The groups of the Appearance page: every section has its title in a margin
 * column on the left and its choices beside it, with a hairline above. Where
 * there is no room for the margin the title goes on top. Wrap the sections and
 * their `SaveBar` in one `SectionStack`.
 */
export function SectionStack({ children }: { children: ReactNode }) {
  return <div className="section-stack">{children}</div>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="section">
      <h2 className="section-title">{title}</h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
