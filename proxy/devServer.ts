import type { Plugin, ViteDevServer } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { route } from "./router.js";

/**
 * Mounts the proxy on Vite's dev server at /api/*.
 *
 * This runs in Node, inside the Vite process. The key is read from
 * process.env here and never passes through the client bundle — which is why
 * development can use the real API without weakening the M0 guarantee.
 */
export function proxyDevServer(): Plugin {
  return {
    name: "jovi-proxy-dev",
    configureServer(server: ViteDevServer) {
      server.middlewares.use("/api", (req: IncomingMessage, res: ServerResponse, next) => {
        void (async () => {
          try {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk as Buffer);
            const body = Buffer.concat(chunks);

            const request = new Request(`http://localhost/api${req.url ?? ""}`, {
              method: req.method ?? "GET",
              headers: new Headers(
                Object.entries(req.headers).filter(
                  (e): e is [string, string] => typeof e[1] === "string",
                ),
              ),
              ...(body.length > 0 ? { body } : {}),
            });

            const response = await route(request);
            res.statusCode = response.status;
            response.headers.forEach((value, key) => res.setHeader(key, value));
            res.end(Buffer.from(await response.arrayBuffer()));
          } catch (err) {
            console.error("[proxy-dev]", err);
            next(err);
          }
        })();
      });
    },
  };
}
