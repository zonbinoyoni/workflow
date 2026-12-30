const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");

const root = __dirname;
const publicDir = path.join(root, "public");
const dataDir = path.join(root, "data");
const dataFile = path.join(dataDir, "blocks.json");
const secondDataFile = path.join(dataDir, "blocks-second.json");
const port = Number(process.env.PORT) || 3000;

const contentTypes = {
  "/": "text/html; charset=utf-8",
  "/index.html": "text/html; charset=utf-8",
  "/editor.html": "text/html; charset=utf-8",
  "/styles.css": "text/css; charset=utf-8",
  "/app.js": "text/javascript; charset=utf-8",
  "/robots.txt": "text/plain; charset=utf-8",
};

const noIndexHeaders = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
  "Cache-Control": "no-store",
};

async function ensureDataFile(filePath) {
  await fs.mkdir(dataDir, { recursive: true });
  try {
    await fs.access(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await fs.writeFile(filePath, JSON.stringify({ blocks: [] }, null, 2));
  }
}

function isValidDocument(document) {
  return (
    document &&
    typeof document === "object" &&
    Array.isArray(document.blocks) &&
    document.blocks.every(
      (block) =>
        block &&
        typeof block.id === "string" &&
        typeof block.title === "string" &&
        typeof block.description === "string" &&
        (block.url === undefined || typeof block.url === "string") &&
        Number.isFinite(block.x) &&
        block.x >= 0 &&
        Number.isFinite(block.y) &&
        block.y >= 0 &&
        (block.width === undefined || (Number.isFinite(block.width) && block.width >= 140)) &&
        (block.height === undefined || (Number.isFinite(block.height) && block.height >= 56)) &&
        (block.fontScale === undefined || (Number.isFinite(block.fontScale) && block.fontScale >= 0.6 && block.fontScale <= 4)) &&
        Array.isArray(block.subblocks) &&
        block.subblocks.every(
          (item) =>
            item &&
            typeof item.id === "string" &&
            typeof item.title === "string" &&
            typeof item.comment === "string" &&
            typeof item.url === "string",
        ),
    )
  );
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...noIndexHeaders,
  });
  response.end(JSON.stringify(value));
}

async function readRequestBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 5 * 1024 * 1024) {
      const error = new Error("Request body is too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const selectedDataFile = url.searchParams.get("dataset") === "second" ? secondDataFile : dataFile;

  if (url.pathname === "/api/blocks") {
    if (request.method === "GET") {
      try {
        await ensureDataFile(selectedDataFile);
        const document = JSON.parse(await fs.readFile(selectedDataFile, "utf8"));
        return sendJson(response, 200, document);
      } catch (error) {
        console.error("Could not read blocks:", error);
        return sendJson(response, 500, { error: "Не удалось прочитать файл с данными." });
      }
    }

    if (request.method === "PUT") {
      try {
        const document = JSON.parse(await readRequestBody(request));
        if (!isValidDocument(document)) {
          return sendJson(response, 400, { error: "Некорректный формат данных." });
        }
        await ensureDataFile(selectedDataFile);
        const temporaryFile = `${selectedDataFile}.tmp`;
        await fs.writeFile(temporaryFile, JSON.stringify(document, null, 2), "utf8");
        await fs.rename(temporaryFile, selectedDataFile);
        return sendJson(response, 200, { ok: true });
      } catch (error) {
        if (error.status === 413) {
          return sendJson(response, 413, { error: "Слишком большой объем данных." });
        }
        if (error instanceof SyntaxError) {
          return sendJson(response, 400, { error: "Не удалось разобрать JSON." });
        }
        console.error("Could not save blocks:", error);
        return sendJson(response, 500, { error: "Не удалось сохранить данные." });
      }
    }

    response.setHeader("Allow", "GET, PUT");
    return sendJson(response, 405, { error: "Метод не поддерживается." });
  }

  const contentType = contentTypes[url.pathname];
  if (request.method !== "GET" || !contentType) {
    response.writeHead(404, noIndexHeaders);
    return response.end("Not found");
  }

  try {
    if (url.pathname === "/robots.txt") {
      response.writeHead(200, {
        "Content-Type": contentType,
        ...noIndexHeaders,
      });
      return response.end("User-agent: *\nDisallow: /\n");
    }

    const fileName = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const contents = await fs.readFile(path.join(publicDir, fileName));
    response.writeHead(200, { "Content-Type": contentType, ...noIndexHeaders });
    response.end(contents);
  } catch (error) {
    console.error("Could not serve page:", error);
    response.writeHead(500);
    response.end("Не удалось открыть страницу.");
  }
});

ensureDataFile(dataFile)
  .then(() => {
    server.listen(port, "127.0.0.1", () => {
      console.log(`Страница доступна: http://127.0.0.1:${port}`);
      console.log(`Данные хранятся в: ${dataFile}`);
    });
  })
  .catch((error) => {
    console.error("Could not initialize data file:", error);
    process.exitCode = 1;
  });
