/** What a line says once its item is chosen: the name, and under it the item's description. It can be changed there. */
export const itemLineText = ({ name, description }: { name: string; description?: string | null }) => (description?.trim() ? `${name}\n${description.trim()}` : name);
