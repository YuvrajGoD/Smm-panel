import { handleCreateQrOrder } from '../../../lib/server/famgatewayHandlers.ts';
import type { ApiRequest, ApiResponse } from '../../../lib/server/security.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleCreateQrOrder(req, res);
}
