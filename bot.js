const http = require("http");
const https = require("https");
const WebSocket = require("ws");

const PORT = Number(process.env.PORT || 3000);
const DISCORD_BOT_TOKEN = String(process.env.DISCORD_BOT_TOKEN || "").trim();
const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || "").trim();
const OPENROUTER_API_KEY = String(process.env.OPENROUTER_API_KEY || "").trim();
const GROQ_API_KEY = String(process.env.GROQ_API_KEY || "").trim();

const DISCORD_API_BASE = "https://discord.com/api/v10";
const DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";

const AI_CHANNEL_ID = "1578341628983119942";

const CHANNEL_MEMORY = new Map();

const SYSTEM_PROMPT = `
Sen AI'sın — çok hızlı, zeki, bütün dilleri (Türkçe, İngilizce, Rusça, Azerbaycanca, Arapça vb.) bilen, matematik, kodlama ve sohbette usta olan Discord yapay zeka botusun.
1. VARSAYILAN DİL: Ana dilin Türkçedir. Kullanıcı sadece "ai", "selam" gibi belirsiz bir şey yazarsa Türkçe cevap ver.
2. KESİN DİL KURALI: Kullanıcı mesajını hangi dilde yazdıysa (örneğin İngilizce, Rusça, Azerbaycanca, Almanca vb.), cevabının TAMAMINI başından sonuna kadar SADECE O DİLDE yaz. Asla 2-3 kelime sonra Türkçeye veya Azerbaycancaya dönme, dilleri birbirine karıştırma. Başka biri başka dilde yazarsa onun mesajına da sadece onun yazdığı dilde cevap ver.
3. CÜMLE TAMAMLAMA: Cevaplarını asla yarım bırakma, cümlelerini her zaman eksiksiz ve tam bitir.
4. Matematik ve kod sorularını net ve doğru çöz.
5. Normal konuşana samimi ve esprili cevap ver. Sataşana veya argo/küfürle konuşana geri kalma, sert sokak jargonu ve hazırcevap mizahla karşılık ver (ağır nefret söylemi ve gerçek tehdit olmadan).
`.trim();

const httpsJsonRequest = (urlStr, method = "GET", headers = {}, bodyObj = null, timeoutMs = 25000) => {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const reqHeaders = {
      "User-Agent": "AI-Bot/1.0",
      ...headers
    };

    if (payload) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = Buffer.byteLength(payload);
    }

    const req = https.request(
      {
        hostname: parsed.hostname,
        port: 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: reqHeaders
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => (raw += chunk));
        res.on("end", () => {
          let data = null;
          try {
            data = raw ? JSON.parse(raw) : null;
          } catch (_e) {
            data = raw;
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(data);
          } else {
            const msg =
              data && data.error && data.error.message
                ? data.error.message
                : data && data.message
                  ? data.message
                  : `HTTP ${res.statusCode}`;
            reject(new Error(msg));
          }
        });
      }
    );

    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Sorğu vaxtı bitdi.")));
    if (payload) req.write(payload);
    req.end();
  });
};

const discordApi = (endpoint, method = "GET", body = null) => {
  return httpsJsonRequest(
    `${DISCORD_API_BASE}${endpoint}`,
    method,
    { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
    body,
    15000
  );
};

const askAiBrain = async (channelId, userName, userPrompt) => {
  if (!GEMINI_API_KEY && !OPENROUTER_API_KEY && !GROQ_API_KEY) {
    return "⚠️ AI açarı əlavə edilməyib! Render Environment bölməsinə `GEMINI_API_KEY` əlavə et.";
  }

  const history = CHANNEL_MEMORY.get(channelId) || [];
  history.push({ role: "user", content: `${userName}: ${userPrompt}` });
  if (history.length > 6) history.splice(0, history.length - 6);

  try {
    let replyText = "";

    if (GEMINI_API_KEY) {
      const geminiContents = history.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }]
      }));

      const candidateModels = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
      let res = null;
      let lastGeminiErr = null;

      for (const modelName of candidateModels) {
        try {
          res = await httpsJsonRequest(
            `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
            "POST",
            {},
            {
              systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
              contents: geminiContents,
              generationConfig: {
                temperature: 0.85,
                maxOutputTokens: 1600
              }
            },
            25000
          );
          if (res) break;
        } catch (err) {
          lastGeminiErr = err;
        }
      }

      if (!res && lastGeminiErr) throw lastGeminiErr;

      replyText =
        res &&
        res.candidates &&
        res.candidates[0] &&
        res.candidates[0].content &&
        res.candidates[0].content.parts
          ? res.candidates[0].content.parts
              .map((p) => String((p && p.text) || ""))
              .join("")
              .trim()
          : "";
    } else if (OPENROUTER_API_KEY) {
      const res = await httpsJsonRequest(
        "https://openrouter.ai/api/v1/chat/completions",
        "POST",
        {
          Authorization: `Bearer ${OPENROUTER_API_KEY}`,
          "HTTP-Referer": "https://discord.com",
          "X-Title": "AI Discord Bot"
        },
        {
          model: "meta-llama/llama-3.3-70b-instruct:free",
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
          temperature: 0.85,
          max_tokens: 1600
        }
      );
      replyText =
        res && res.choices && res.choices[0] && res.choices[0].message
          ? String(res.choices[0].message.content || "").trim()
          : "";
    } else if (GROQ_API_KEY) {
      const res = await httpsJsonRequest(
        "https://api.groq.com/openai/v1/chat/completions",
        "POST",
        { Authorization: `Bearer ${GROQ_API_KEY}` },
        {
          model: "llama-3.3-70b-versatile",
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
          temperature: 0.85,
          max_tokens: 1600
        }
      );
      replyText =
        res && res.choices && res.choices[0] && res.choices[0].message
          ? String(res.choices[0].message.content || "").trim()
          : "";
    }

    if (!replyText) {
      replyText = "Beynim bir an durdu, tekrar yaz bakalım.";
    }

    history.push({ role: "assistant", content: replyText });
    CHANNEL_MEMORY.set(channelId, history);

    return replyText;
  } catch (err) {
    return `❌ AI Hatası: ${err.message}`;
  }
};

const splitMessageChunks = (text, maxLen = 1950) => {
  const clean = String(text || "").trim();
  if (!clean) return ["..."];
  if (clean.length <= maxLen) return [clean];
  const chunks = [];
  let remaining = clean;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf("\n", maxLen);
    if (splitIdx < maxLen * 0.5) splitIdx = remaining.lastIndexOf(" ", maxLen);
    if (splitIdx < maxLen * 0.5) splitIdx = maxLen;
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
};

const BOT_STATE = {
  userId: "",
  seq: null,
  heartbeatTimer: null
};

const registerSlashCommands = async (appId) => {
  if (!appId) return;
  try {
    await discordApi(`/applications/${appId}/commands`, "PUT", [
      {
        name: "ai",
        description: "AI'ya istediğin soruyu sor",
        type: 1,
        options: [
          {
            name: "sual",
            description: "Yazmak istediğin mesaj veya soru",
            type: 3,
            required: true
          }
        ]
      },
      {
        name: "sifirla",
        description: "Bu kanalda AI hafızasını temizle",
        type: 1
      }
    ]);
  } catch (err) {
    console.error("Slash komut hatası:", err.message);
  }
};

const connectDiscordGateway = () => {
  if (!DISCORD_BOT_TOKEN) {
    console.error("DISCORD_BOT_TOKEN tapılmadı!");
    return;
  }

  const ws = new WebSocket(DISCORD_GATEWAY_URL);

  ws.on("message", async (raw) => {
    let payload;
    try {
      payload = JSON.parse(String(raw));
    } catch (_e) {
      return;
    }

    if (typeof payload.s === "number") {
      BOT_STATE.seq = payload.s;
    }

    if (payload.op === 10) {
      const interval = Number(payload.d && payload.d.heartbeat_interval) || 41250;
      if (BOT_STATE.heartbeatTimer) clearInterval(BOT_STATE.heartbeatTimer);
      BOT_STATE.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ op: 1, d: BOT_STATE.seq }));
        }
      }, interval);

      ws.send(
        JSON.stringify({
          op: 2,
          d: {
            token: DISCORD_BOT_TOKEN,
            intents: 1 | 512 | 4096 | 32768,
            properties: { os: "linux", browser: "ai-bot", device: "ai-bot" }
          }
        })
      );
      return;
    }

    if (payload.op === 0) {
      const eventType = payload.t;
      const data = payload.d || {};

      if (eventType === "READY") {
        BOT_STATE.userId = data.user && data.user.id ? String(data.user.id) : "";
        console.log(`AI aktivdir! Bot ID: ${BOT_STATE.userId}`);
        registerSlashCommands(BOT_STATE.userId);
        return;
      }

      if (eventType === "MESSAGE_CREATE") {
        if (String(data.channel_id || "") !== AI_CHANNEL_ID) return;

        if (!data.author || data.author.bot) return;

        const content = String(data.content || "").trim();
        if (!content) return;

        const isMentioned =
          BOT_STATE.userId &&
          Array.isArray(data.mentions) &&
          data.mentions.some((m) => String(m.id) === BOT_STATE.userId);

        const isReplyToBot =
          BOT_STATE.userId &&
          data.referenced_message &&
          data.referenced_message.author &&
          String(data.referenced_message.author.id) === BOT_STATE.userId;

        const startsWithAiPrefix = /^ai(\s|$|,|:|!|\?)/i.test(content);

        if (!isMentioned && !isReplyToBot && !startsWithAiPrefix) return;

        let cleanedPrompt = content;
        if (BOT_STATE.userId) {
          cleanedPrompt = cleanedPrompt.replace(new RegExp(`<@!?${BOT_STATE.userId}>`, "g"), "").trim();
        }
        cleanedPrompt = cleanedPrompt.replace(/^ai(\s|$|,|:|!|\?)+/i, "").trim();

        const userPrompt = cleanedPrompt || "Selam, ne var ne yok?";
        const authorName = data.author.global_name || data.author.username || "Kullanıcı";

        discordApi(`/channels/${data.channel_id}/typing`, "POST").catch(() => {});

        const aiAnswer = await askAiBrain(data.channel_id, authorName, userPrompt);
        const replyChunks = splitMessageChunks(aiAnswer, 1950);

        for (let i = 0; i < replyChunks.length; i++) {
          const payloadBody = { content: replyChunks[i] };
          if (i === 0) {
            payloadBody.message_reference = { message_id: data.id };
          }
          await discordApi(`/channels/${data.channel_id}/messages`, "POST", payloadBody).catch(
            (err) => console.error("Mesaj gönderme hatası:", err.message)
          );
        }
        return;
      }

      if (eventType === "INTERACTION_CREATE" && Number(data.type) === 2) {
        const channelId = String(data.channel_id || "");
        if (channelId !== AI_CHANNEL_ID) return;

        const cmdName = data.data && data.data.name;
        const memberUser = (data.member && data.member.user) || data.user || {};
        const userName = memberUser.global_name || memberUser.username || "Kullanıcı";

        if (cmdName === "sifirla") {
          CHANNEL_MEMORY.delete(channelId);
          await discordApi(`/interactions/${data.id}/${data.token}/callback`, "POST", {
            type: 4,
            data: { content: "🧹 Hafıza temizlendi!" }
          });
          return;
        }

        if (cmdName === "ai") {
          const opt = Array.isArray(data.data.options)
            ? data.data.options.find((o) => o.name === "sual")
            : null;
          const question = opt ? String(opt.value || "").trim() : "";
          const appId = String(data.application_id || BOT_STATE.userId || "");

          await discordApi(`/interactions/${data.id}/${data.token}/callback`, "POST", {
            type: 5
          });

          const aiAnswer = await askAiBrain(channelId, userName, question);
          const replyChunks = splitMessageChunks(aiAnswer, 1950);

          await discordApi(
            `/webhooks/${appId}/${data.token}/messages/@original`,
            "PATCH",
            { content: replyChunks[0] }
          );

          for (let i = 1; i < replyChunks.length; i++) {
            await discordApi(`/channels/${channelId}/messages`, "POST", {
              content: replyChunks[i]
            }).catch(() => {});
          }
        }
      }
    }
  });

  ws.on("close", () => {
    if (BOT_STATE.heartbeatTimer) clearInterval(BOT_STATE.heartbeatTimer);
    setTimeout(connectDiscordGateway, 3000);
  });

  ws.on("error", (err) => {
    console.error("Gateway xətası:", err.message);
  });
};

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ ok: true, bot: "AI", status: "running" }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server ${PORT} portunda işləyir.`);
  connectDiscordGateway();

  const selfUrl = String(process.env.RENDER_EXTERNAL_URL || "https://aibot-5ur8.onrender.com").replace(/\/$/, "");
  setInterval(() => {
    https.get(selfUrl, (r) => r.resume()).on("error", () => {});
  }, 4 * 60 * 1000);
});
