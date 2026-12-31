const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env.local") });

const root = __dirname;
const publicDir = path.join(root, "docs");
const dataDir = path.join(root, "data");
const dataFile = path.join(dataDir, "blocks.json");
const secondDataFile = path.join(dataDir, "blocks-second.json");
const port = Number(process.env.PORT) || 3000;
const supabaseUrl = process.env.SUPABASE_URL;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const supabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);

const contentTypes = {
  "/": "text/html; charset=utf-8",
  "/index.html": "text/html; charset=utf-8",
  "/editor.html": "text/html; charset=utf-8",
  "/styles.css": "text/css; charset=utf-8",
  "/app.js": "text/javascript; charset=utf-8",
  "/supabase-config.js": "text/javascript; charset=utf-8",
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

function supabaseHeaders() {
    return {
      apikey: supabasePublishableKey,
      Authorization: `Bearer ${supabasePublishableKey}`,
      "Content-Type": "application/json",
    };
}

async function readSupabaseDocument(sectionKey) {
    if (!supabaseConfigured) {
      const error = new Error("Supabase не настроен.");
      error.status = 503;
      throw error;
    }

    const response = await fetch(
      `${supabaseUrl}/rest/v1/editor_documents?section_key=eq.${encodeURIComponent(sectionKey)}&select=data`,
      { headers: supabaseHeaders() },
    );
    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(payload.message || "Не удалось прочитать документ из Supabase.");
      error.status = response.status;
      throw error;
    }
    return payload[0]?.data || null;
}

async function writeSupabaseDocument(sectionKey, document) {
    if (!supabaseConfigured) {
      const error = new Error("Supabase не настроен.");
      error.status = 503;
      throw error;
    }

    const response = await fetch(`${supabaseUrl}/rest/v1/editor_documents`, {
      method: "POST",
      headers: {
        ...supabaseHeaders(),
        Prefer: "resolution=merge-duplicates",
      },
      body: JSON.stringify([{ section_key: sectionKey, data: document }]),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(payload?.message || "Не удалось сохранить документ в Supabase.");
      error.status = response.status;
      throw error;
    }
}

async function readLocalDocument(sectionKey) {
    const localFile = sectionKey === "second" ? secondDataFile : dataFile;
    await ensureDataFile(localFile);
    return JSON.parse(await fs.readFile(localFile, "utf8"));
}

async function readDocument(sectionKey) {
    const document = await readSupabaseDocument(sectionKey);
    if (document) return document;

    const localDocument = await readLocalDocument(sectionKey);
    await writeSupabaseDocument(sectionKey, localDocument);
    return localDocument;
}

function documentErrorStatus(error) {
    return error.status >= 400 && error.status < 600 ? error.status : 500;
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
    ) &&
    (document.visualLinks === undefined ||
      (Array.isArray(document.visualLinks) &&
        document.visualLinks.every(
          (link) =>
            link &&
            typeof link === "object" &&
            typeof link.sourceId === "string" &&
            typeof link.targetId === "string" &&
            link.sourceId !== link.targetId,
        )))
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
  const sectionKey = url.searchParams.get("dataset") === "second" ? "second" : "primary";

  if (url.pathname === "/api/supabase-status") {
    if (!supabaseConfigured) {
      return sendJson(response, 503, { error: "Supabase не настроен." });
    }
    try {
      const result = await fetch(`${supabaseUrl}/rest/v1/editor_documents?select=section_key&limit=5`, {
        headers: {
          apikey: supabasePublishableKey,
          Authorization: `Bearer ${supabasePublishableKey}`,
        },
      });
      const payload = await result.json();
      if (result.status === 404) {
        return sendJson(response, 200, {
          connected: true,
          tableExists: false,
          tables: [],
          rows: [],
        });
      }
      if (!result.ok) throw new Error(payload.message || "Не удалось подключиться к Supabase.");
      return sendJson(response, 200, {
        connected: true,
        tableExists: true,
        tables: ["editor_documents"],
        rows: payload,
      });
    } catch (error) {
      console.error("Could not connect to Supabase:", error);
      return sendJson(response, 502, { error: "Не удалось подключиться к Supabase." });
    }
  }

  if (url.pathname === "/api/blocks") {
    if (request.method === "GET") {
      try {
        const document = await readDocument(sectionKey);
        return sendJson(response, 200, document);
      } catch (error) {
        console.error("Could not read blocks:", error);
        return sendJson(response, documentErrorStatus(error), {
          error: error.message || "Не удалось прочитать данные.",
        });
      }
    }

    if (request.method === "PUT") {
      try {
        const document = JSON.parse(await readRequestBody(request));
        if (!isValidDocument(document)) {
          return sendJson(response, 400, { error: "Некорректный формат данных." });
        }
        await writeSupabaseDocument(sectionKey, document);
        return sendJson(response, 200, { ok: true });
      } catch (error) {
        if (error.status === 413) {
          return sendJson(response, 413, { error: "Слишком большой объем данных." });
        }
        if (error instanceof SyntaxError) {
          return sendJson(response, 400, { error: "Не удалось разобрать JSON." });
        }
        console.error("Could not save blocks:", error);
        return sendJson(response, documentErrorStatus(error), {
          error: error.message || "Не удалось сохранить данные.",
        });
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

server.listen(port, "127.0.0.1", () => {
  console.log(`Страница доступна: http://127.0.0.1:${port}`);
  console.log(`Хранилище данных: ${supabaseConfigured ? "Supabase" : "не настроено"}`);
});
