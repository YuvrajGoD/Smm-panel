import { handleFamGatewayWebhook } from '../../../lib/server/famgatewayHandlers.ts';
import type { ApiRequest, ApiResponse } from '../../../lib/server/security.ts';

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleFamGatewayWebhook(req, res);
}
