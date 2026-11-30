import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createTriageServer } from "../app.mjs";

const manualReview = { status: "manual_review", topic: null, draft: null };

async function startApi(t, classify) {
  const server = createTriageServer(classify);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/triage`;

  return async function post(body) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(2500),
    });
    return [response.status, await response.json()];
  };
}

test("invalid input returns 400 before calling the model", async t => {
  const classify = t.mock.fn();
  const post = await startApi(t, classify);
  const bodies = ["", "{", "null", "[]", "{}", '"text"', '{"text":null}', '{"text":42}',
    JSON.stringify({ text: "" }), JSON.stringify({ text: " \t\n " })];
  for (const body of bodies) {
    assert.deepEqual(await post(body), [400, { status: "invalid_input" }], body);
  }
  assert.equal(classify.mock.callCount(), 0);
});

test("valid input returns a topic and draft for all three topics", async t => {
  const post = await startApi(t);
  for (const [text, topic] of [
    ["Когда доставка?", "delivery"], ["Какая цена?", "pricing"], ["Здравствуйте!", "other"],
  ]) {
    assert.deepEqual(await post(JSON.stringify({ text })), [200, {
      status: "ready", topic, draft: "Спасибо за обращение. Уточним детали заявки.",
    }]);
  }
});

test("each simulated failure returns manual review with both fields cleared", async t => {
  const post = await startApi(t);
  for (const marker of ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
    assert.deepEqual(await post(JSON.stringify({ text: marker })), [200, manualReview], marker);
  }
});

test("valid JSON with a missing or mistyped model field requires manual review", async t => {
  const post = await startApi(t, text => text);
  for (const output of [null, [], {}, { topic: "other" }, { draft: "Ответ" }, { topic: "other", draft: 1 }]) {
    const body = JSON.stringify({ text: JSON.stringify(output) });
    assert.deepEqual(await post(body), [200, manualReview], body);
  }
});

test("only validated fields reach the manager", async t => {
  const post = await startApi(t, () => JSON.stringify({
    status: "wrong", topic: "other", draft: " Готово. ", extra: true,
  }));
  assert.deepEqual(await post('{"text":"test"}'), [200, {
    status: "ready", topic: "other", draft: "Готово.",
  }]);
});

test("the deadline cancels the model and releases the request even if the model ignores it", async t => {
  let modelSignal;
  const post = await startApi(t, (_text, { signal }) => {
    modelSignal = signal;
    return new Promise(() => {});
  });
  assert.deepEqual(await post('{"text":"test"}'), [200, manualReview]);
  assert.equal(modelSignal.aborted, true);
});
