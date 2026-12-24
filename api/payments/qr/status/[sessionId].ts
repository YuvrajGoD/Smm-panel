import { handleCheckQrStatus } from '../../../../lib/server/famgatewayHandlers.ts';
import type { ApiRequest, ApiResponse } from '../../../../lib/server/security.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const rawParam = req.query?.sessionId;
  const sessionId = Array.isArray(rawParam) ? rawParam[0] ?? '' : rawParam ?? '';
  await handleCheckQrStatus(req, res, sessionId);
}
