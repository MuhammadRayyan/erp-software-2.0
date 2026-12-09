/**
 * Legacy invoice PDF URL. Old bookmarks and links still point here; the PDF
 * now lives at /api/businesses/:businessId/documents/sales-invoice/:id/pdf,
 * which does its own auth and permission checks.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string; invoiceId: string }> },
) {
  const { businessId, invoiceId } = await params;
  // A relative Location keeps the browser on whatever host/scheme the proxy served.
  const location = `/api/businesses/${encodeURIComponent(businessId)}/documents/sales-invoice/${encodeURIComponent(invoiceId)}/pdf${new URL(request.url).search}`;
  return new Response(null, { status: 308, headers: { Location: location, "Cache-Control": "no-store" } });
}
