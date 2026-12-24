import { handlePaymentsConfig } from '../../lib/server/famgatewayHandlers.ts';
import type { ApiRequest, ApiResponse } from '../../lib/server/security.ts';

export default function handler(req: ApiRequest, res: ApiResponse): void {
  handlePaymentsConfig(req, res);
}
