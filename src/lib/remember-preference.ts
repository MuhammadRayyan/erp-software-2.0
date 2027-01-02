/** Keeps a choice of this person in this business for the next visit. A failure only means that it isn't remembered. */
export function rememberPreference(businessId: string, key: string, value: string) {
  void fetch(`/api/businesses/${businessId}/preferences`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ preferences: { [key]: value } }),
    keepalive: true,
  }).catch(() => {});
}
