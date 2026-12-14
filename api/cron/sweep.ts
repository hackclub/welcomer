import { config } from "../../src/config.js";
import { channelManager, log } from "../../src/services.js";

export default {
  async fetch(request: Request): Promise<Response> {
    const secret = process.env.CRON_SECRET;
    if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (config.REMOVAL_AFTER_DAYS <= 0) {
      return Response.json({ removed: 0, skipped: "removal disabled" });
    }
    try {
      const removed = await channelManager.removeExpiredUsers();
      return Response.json({ removed });
    } catch (e) {
      await log.exception("Error during expired-user removal sweep", e);
      return Response.json({ error: "sweep failed" }, { status: 500 });
    }
  },
};
