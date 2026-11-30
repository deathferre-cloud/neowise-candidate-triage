import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify as mockClassify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const topics = new Set(["delivery", "pricing", "other"]);
const manualReview = { status: "manual_review", topic: null, draft: null };
const modelTimeoutMs = 300;

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readText(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof input?.text === "string" ? input.text.trim() : "";
  } catch {
    return "";
  }
}

async function analyze(text, classify) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(controller.signal.reason);
    }, modelTimeoutMs);
  });

  try {
    const output = await Promise.race([classify(text, { signal: controller.signal }), deadline]);
    const { topic, draft } = JSON.parse(output);
    if (!topics.has(topic) || typeof draft !== "string" || !draft.trim()) return manualReview;
    return { status: "ready", topic, draft: draft.trim() };
  } catch {
    return manualReview;
  } finally {
    clearTimeout(timer);
  }
}

export function createTriageServer(classify = mockClassify) {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      const text = await readText(request);
      if (!text) return json(response, 400, { status: "invalid_input" });
      json(response, 200, await analyze(text, classify));
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}
