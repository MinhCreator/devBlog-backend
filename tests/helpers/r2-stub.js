import http from "node:http";

// Minimal in-memory S3-ish server for upload tests. Requests are path-style
// (/<bucket>/<key>) and signatures are not verified — only the object
// lifecycle (PUT/HEAD/GET+Range/DELETE) matters here.
const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

export async function startR2Stub() {
  const objects = new Map(); // key -> { body: Buffer, contentType: string }
  let etagCounter = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const [, bucket, ...rest] = url.pathname.split("/");
    if (!bucket) return res.writeHead(400).end();
    const key = rest.map(decodeURIComponent).join("/");

    if (req.method === "PUT") {
      const body = await readBody(req);
      objects.set(key, {
        body,
        contentType: req.headers["content-type"] || "application/octet-stream",
      });
      etagCounter += 1;
      res.writeHead(200, { ETag: `"etag-${etagCounter}"` });
      return res.end();
    }

    if (req.method === "HEAD") {
      const object = objects.get(key);
      if (!object) return res.writeHead(404).end();
      res.writeHead(200, {
        "Content-Type": object.contentType,
        "Content-Length": String(object.body.length),
        ETag: `"stub-${object.body.length}"`,
      });
      return res.end();
    }

    if (req.method === "GET") {
      const object = objects.get(key);
      if (!object) return res.writeHead(404).end();
      const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
      if (match) {
        const start = Number(match[1]);
        const end = Math.min(Number(match[2]), object.body.length - 1);
        const slice = object.body.subarray(start, end + 1);
        res.writeHead(206, {
          "Content-Type": object.contentType,
          "Content-Length": String(slice.length),
          "Content-Range": `bytes ${start}-${end}/${object.body.length}`,
        });
        return res.end(slice);
      }
      res.writeHead(200, {
        "Content-Type": object.contentType,
        "Content-Length": String(object.body.length),
      });
      return res.end(object.body);
    }

    if (req.method === "DELETE") {
      objects.delete(key);
      return res.writeHead(204).end();
    }

    return res.writeHead(405).end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    stop: () =>
      new Promise((resolve) => {
        server.closeIdleConnections?.();
        server.close(() => resolve());
      }),
  };
}
