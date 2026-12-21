import worker from "./index.ts";
import { handleProviderRequest } from "./providers.ts";

export default {
  async scheduled(controller: ScheduledController, env: any, ctx: ExecutionContext): Promise<void> {
    if (worker.scheduled) await worker.scheduled(controller, env, ctx);
  },
  async fetch(request: Request, env: any, ctx: ExecutionContext): Promise<Response> {
    const providerResponse = await handleProviderRequest(request, env);
    if (providerResponse) return providerResponse;
    return worker.fetch(request, env, ctx);
  },
};
