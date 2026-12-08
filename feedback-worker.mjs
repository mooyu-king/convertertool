const topics = new Map([
  ["suggestion", "Suggestion"],
  ["question", "Question"],
  ["problem", "Problem report"],
]);
const maxBodyBytes = 16_384;
const emailPattern = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;

function reply(status, data, headers = {}) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let text = "";
  let size = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maxBodyBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

async function sendFeedback(request, env, url) {
  if (request.method !== "POST") {
    return reply(405, { error: "Use the blog form to send feedback." }, { Allow: "POST" });
  }

  if (request.headers.get("Origin") !== url.origin) {
    return reply(403, { error: "Open the blog on this site to send feedback." });
  }

  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return reply(415, { error: "Use the blog form to send feedback." });
  }

  if (Number(request.headers.get("Content-Length")) > maxBodyBytes) {
    return reply(413, { error: "Your message is too long." });
  }

  const unavailable = "Feedback is temporarily unavailable. Please try again later.";
  if (!env.BLOG_FEEDBACK_EMAIL || !env.BLOG_FEEDBACK_LIMIT || !env.FEEDBACK_FROM || !env.FEEDBACK_TO) {
    return reply(503, { error: unavailable });
  }

  let allowed;
  try {
    allowed = await env.BLOG_FEEDBACK_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
  } catch {
    return reply(503, { error: unavailable });
  }
  if (!allowed.success) {
    return reply(429, { error: "Too many messages. Please wait a minute and try again." }, { "Retry-After": "60" });
  }

  let payload;
  try {
    const body = await readBody(request);
    if (body === null) return reply(413, { error: "Your message is too long." });
    payload = JSON.parse(body);
  } catch {
    return reply(400, { error: "The message couldn't be read. Please try again." });
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.company) {
    return reply(400, { error: "Please check the form and try again." });
  }

  const topic = topics.get(payload.topic);
  const message = typeof payload.message === "string" ? payload.message.trim() : "";
  const email = typeof payload.email === "string" ? payload.email.trim() : "";

  if (!topic || !message || message.length > 2000 || message.includes("\0")) {
    return reply(400, { error: "Choose a topic and enter a message of up to 2,000 characters." });
  }
  if (email && (email.length > 254 || !emailPattern.test(email))) {
    return reply(400, { error: "Enter a valid email address or leave it blank." });
  }

  try {
    const result = await env.BLOG_FEEDBACK_EMAIL.send({
      from: env.FEEDBACK_FROM,
      to: env.FEEDBACK_TO,
      ...(email ? { replyTo: email } : {}),
      subject: "[mp4togif.site] Blog feedback — " + topic,
      text: "Page: https://mp4togif.site/blog/\nTopic: " + topic +
        "\nReply email: " + (email || "Not provided") + "\n\n" + message,
    });

    if (!result?.messageId) return reply(503, { error: unavailable });
    return reply(200, { sent: true });
  } catch {
    return reply(503, { error: unavailable });
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/blog-feedback" || url.pathname === "/api/blog-feedback/") {
      return sendFeedback(request, env, url);
    }
    return env.ASSETS.fetch(request);
  },
};
