import type { ComboboxOption } from "@/components/ui/combobox";

type ProjectChoice = { id: string; code?: string; name: string; customerId?: string | null; customerIds?: string[]; customerName?: string | null };

/** The customer's projects first, then those of others with whose they are. Choosing one of these adds the customer to it (`addCustomerToProjects`). */
export function projectsForCustomer<Project extends ProjectChoice>(projects: readonly Project[], customerId: string | null | undefined): (Project & { note?: string })[] {
  if (!customerId) return [...projects];
  const own: Project[] = [];
  const others: (Project & { note?: string })[] = [];
  for (const project of projects) {
    const clients = project.customerIds?.length ? project.customerIds : project.customerId ? [project.customerId] : [];
    if (!clients.length || clients.includes(customerId)) own.push(project);
    else others.push({ ...project, note: project.customerName ?? undefined });
  }
  return [...own, ...others];
}

/** Projects as a dropdown lists them. */
export const projectOptions = (projects: readonly (ProjectChoice & { note?: string })[]): ComboboxOption[] =>
  projects.map(({ id, code, name, note }) => ({ value: id, label: code ? `${code} — ${name}` : name, description: note, keywords: [code ?? "", name].filter(Boolean) }));
