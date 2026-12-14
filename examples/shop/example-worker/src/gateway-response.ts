// Example only: read, never run.
export function parseGatewayResponse(body: { status: string }): { approved: boolean } {
  if (body.status === 'APPROVED') {
    return { approved: true };
  }
  return { approved: false };
}
