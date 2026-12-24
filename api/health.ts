import { handleHealth } from '../lib/server/famgatewayHandlers.ts';
import type { ApiRequest, ApiResponse } from '../lib/server/security.ts';

export default function handler(req: ApiRequest, res: ApiResponse): void {
  handleHealth(req, res);
}
