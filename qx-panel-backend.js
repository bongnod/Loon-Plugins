/**
 * QX Panel Plus — Quantumult X [http_backend] local API bridge
 *
 * Deployment in Quantumult X configuration:
 *
 * [http_backend]
 * ; Local file (placed in Quantumult X/Scripts/qx-panel-backend.js):
 * qx-panel-backend.js, tag=QX Panel Plus, path=^/qx-panel/v1/, enabled=true
 *
 * ; Or remote URL with optional Bearer token via URL fragment (#token=...):
 * https://example.com/qx-panel-backend.js#token=change-me, tag=QX Panel Plus, path=^/qx-panel/v1/, enabled=true
 *
 * IMPORTANT: After adding or modifying [http_backend], restart Quantumult X VPN
 * (turn VPN off & on, or long-press the windmill icon -> Update -> Restart)
 * so the local server on port 9999 starts listening.
 *
 * Default local address: http://127.0.0.1:9999/qx-panel/v1/
 */

// Optional static token for local-file installations (overridden by #token=... when loaded via URL).
const DEFAULT_TOKEN = "";
const API_VERSION = 2;
const ACTION_TIMEOUT_MS = 3500;
const GLOBAL_TIMEOUT_MS = 8500;

let responded = false;
let globalTimer = null;

function getConfiguredToken() {
  try {
    if (typeof $environment !== "undefined" && $environment && $environment.variables && $environment.variables.token) {
      return String($environment.variables.token).trim();
    }
  } catch (_) {}
  try {
    if (typeof $prefs !== "undefined" && $prefs && typeof $prefs.valueForKey === "function") {
      const saved = $prefs.valueForKey("qx_panel_token");
      if (saved && String(saved).trim()) return String(saved).trim();
    }
  } catch (_) {}
  return DEFAULT_TOKEN.trim();
}

function readHeader(headers, targetName) {
  if (!headers || typeof headers !== "object") return "";
  const lower = targetName.toLowerCase();
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === lower) {
      return String(headers[keys[i]] || "");
    }
  }
  return "";
}

function extractToken(headers) {
  const auth = readHeader(headers, "authorization").trim();
  if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, "").trim();
  const custom = readHeader(headers, "x-qx-token").trim();
  if (custom) return custom;
  return "";
}

function jsonResponse(statusCode, statusText, payload) {
  if (responded) return;
  responded = true;
  if (globalTimer !== null && typeof clearTimeout === "function") {
    try {
      clearTimeout(globalTimer);
    } catch (_) {}
  }
  $done({
    status: "HTTP/1.1 " + statusCode + " " + statusText,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection": "Close",
    },
    body: JSON.stringify(payload),
  });
}

function parseBody() {
  const raw = typeof $request !== "undefined" && $request ? $request.body : "";
  if (!raw || typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    return {};
  }
}

function routePath() {
  const rawPath = (typeof $request !== "undefined" && $request && ($request.path || $request.url)) || "/";
  const cleaned = String(rawPath).replace(/^https?:\/\/[^/]+/i, "").split("?")[0].replace(/\/+$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (!parts.length) return "/ping";
  const last = parts[parts.length - 1].toLowerCase();
  const prev = parts.length >= 2 ? parts[parts.length - 2].toLowerCase() : "";
  if (prev === "dns" && last === "clear") return "/dns/clear";
  if (last === "ping" || last === "health") return "/ping";
  if (last === "snapshot" || last === "mode" || last === "policy" || last === "benchmark" || last === "traffic") {
    return "/" + last;
  }
  // Bare prefix such as /qx-panel/v1 or /qx-panel/v1/ responds with /ping health check
  if (/^v\d+$/i.test(last) || last === "qx-panel") return "/ping";
  return "/" + last;
}

function sendConfig(action, content, timeoutMs) {
  if (typeof $configuration === "undefined" || !$configuration || typeof $configuration.sendMessage !== "function") {
    return Promise.resolve({ error: "$configuration API unavailable" });
  }
  const msg = content === undefined ? { action: action } : { action: action, content: content };
  const limit = typeof timeoutMs === "number" ? timeoutMs : ACTION_TIMEOUT_MS;
  return new Promise(function (resolve) {
    let settled = false;
    let timer = null;
    const finish = function (val) {
      if (settled) return;
      settled = true;
      if (timer !== null && typeof clearTimeout === "function") {
        try {
          clearTimeout(timer);
        } catch (_) {}
      }
      resolve(val);
    };
    if (typeof setTimeout === "function" && limit > 0) {
      timer = setTimeout(function () {
        finish({ error: "timeout: " + action });
      }, limit);
    }
    try {
      $configuration.sendMessage(msg).then(
        function (res) {
          finish(res && typeof res === "object" ? res : { error: "Empty response from " + action });
        },
        function (err) {
          finish({ error: err && err.error ? String(err.error) : "Rejected: " + action });
        }
      );
    } catch (e) {
      finish({ error: e && e.message ? String(e.message) : "Exception in " + action });
    }
  });
}

function envInfo() {
  const version = typeof $environment !== "undefined" && $environment && $environment.version ? String($environment.version) : "";
  const ssid = typeof $environment !== "undefined" && $environment && $environment.ssid ? String($environment.ssid) : "";
  return { version: version, ssid: ssid };
}

(async function main() {
  if (typeof setTimeout === "function") {
    globalTimer = setTimeout(function () {
      jsonResponse(504, "Gateway Timeout", {
        ok: false,
        backend: "qx-panel-backend",
        apiVersion: API_VERSION,
        error: "Backend timed out waiting for Quantumult X tunnel API",
      });
    }, GLOBAL_TIMEOUT_MS);
  }

  try {
    const expectedToken = getConfiguredToken();
    if (expectedToken) {
      const provided = extractToken(typeof $request !== "undefined" && $request ? $request.headers : null);
      if (provided !== expectedToken) {
        return jsonResponse(401, "Unauthorized", {
          ok: false,
          error: "Invalid or missing token",
        });
      }
    }

    const endpoint = routePath();
    const body = parseBody();
    const env = envInfo();

    if (endpoint === "/ping") {
      const modeRes = await sendConfig("get_running_mode", undefined, 2500);
      return jsonResponse(200, "OK", {
        ok: true,
        backend: "qx-panel-backend",
        apiVersion: API_VERSION,
        t: Date.now(),
        version: env.version,
        ssid: env.ssid,
        runningMode: modeRes.ret && modeRes.ret.running_mode ? modeRes.ret.running_mode : "",
        modeError: modeRes.error ? String(modeRes.error) : "",
        capabilities: {
          mode: !modeRes.error,
          policies: true,
          select: true,
          benchmark: true,
          traffic: true,
          dns: true,
        },
      });
    }

    if (endpoint === "/snapshot") {
      const full = body.full !== false;
      // Run sequentially inside QX Network Extension for stability.
      const modeRes = await sendConfig("get_running_mode", undefined, 2500);
      const stateRes = await sendConfig("get_policy_state", undefined, 3000);
      const customRes = await sendConfig("get_customized_policy", undefined, 3000);
      const trafficRes = full ? await sendConfig("get_traffic_statistics", undefined, 3500) : { ret: null };

      const errors = {};
      if (modeRes.error) errors.mode = String(modeRes.error);
      if (stateRes.error) errors.policyState = String(stateRes.error);
      if (customRes.error) errors.customizedPolicy = String(customRes.error);
      if (full && trafficRes.error) errors.traffic = String(trafficRes.error);

      let proxyPolicy = null;
      const customMap = customRes.ret && typeof customRes.ret === "object" ? customRes.ret : {};
      if (!customMap.proxy && stateRes.ret && stateRes.ret.proxy) {
        const proxyRes = await sendConfig("get_customized_policy", "proxy", 2000);
        if (proxyRes.ret && typeof proxyRes.ret === "object") {
          proxyPolicy = proxyRes.ret.proxy || proxyRes.ret;
        }
      }

      return jsonResponse(200, "OK", {
        ok: true,
        backend: "qx-panel-backend",
        apiVersion: API_VERSION,
        t: Date.now(),
        version: env.version,
        ssid: env.ssid,
        runningMode: modeRes.ret && modeRes.ret.running_mode ? modeRes.ret.running_mode : "",
        policyState: stateRes.ret && typeof stateRes.ret === "object" ? stateRes.ret : {},
        customizedPolicy: customMap,
        proxyPolicy: proxyPolicy,
        traffic: full && !trafficRes.error ? trafficRes.ret : null,
        errors: errors,
      });
    }

    if (endpoint === "/mode") {
      const target = String(body.mode || body.running_mode || "").trim();
      if (target !== "all_direct" && target !== "filter" && target !== "all_proxy") {
        return jsonResponse(400, "Bad Request", {
          ok: false,
          error: "mode must be all_direct, filter, or all_proxy",
        });
      }
      const res = await sendConfig("set_running_mode", { running_mode: target }, 3000);
      if (res.error) {
        return jsonResponse(500, "Internal Server Error", { ok: false, error: String(res.error) });
      }
      return jsonResponse(200, "OK", {
        ok: true,
        runningMode: res.ret && res.ret.running_mode ? res.ret.running_mode : target,
      });
    }

    if (endpoint === "/policy") {
      let dict = null;
      if (body.selections && typeof body.selections === "object" && !Array.isArray(body.selections)) {
        dict = body.selections;
      } else if (body.policy && body.choice) {
        dict = {};
        dict[String(body.policy)] = String(body.choice);
      }
      if (!dict || !Object.keys(dict).length) {
        return jsonResponse(400, "Bad Request", {
          ok: false,
          error: "Provide { policy, choice } or { selections: { group: member } }",
        });
      }
      const res = await sendConfig("set_policy_state", dict, 4000);
      if (res.error) {
        return jsonResponse(500, "Internal Server Error", { ok: false, error: String(res.error) });
      }
      return jsonResponse(200, "OK", {
        ok: true,
        policyState: res.ret || {},
      });
    }

    if (endpoint === "/benchmark") {
      const rawNodes = Array.isArray(body.nodes) ? body.nodes : body.node ? [body.node] : [];
      const nodes = rawNodes
        .map(function (item) {
          return String(item || "").trim();
        })
        .filter(Boolean)
        .slice(0, 30);
      if (!nodes.length) {
        return jsonResponse(400, "Bad Request", {
          ok: false,
          error: "Provide { node } or { nodes: [...] }",
        });
      }
      const res = await sendConfig("url_latency_benchmark", nodes, 7500);
      if (res.error) {
        return jsonResponse(500, "Internal Server Error", { ok: false, error: String(res.error) });
      }
      return jsonResponse(200, "OK", {
        ok: true,
        t: Date.now(),
        results: res.ret || {},
      });
    }

    if (endpoint === "/traffic") {
      const res = await sendConfig("get_traffic_statistics", undefined, 4000);
      if (res.error) {
        return jsonResponse(500, "Internal Server Error", { ok: false, error: String(res.error) });
      }
      return jsonResponse(200, "OK", {
        ok: true,
        t: Date.now(),
        traffic: res.ret,
      });
    }

    if (endpoint === "/dns/clear") {
      const res = await sendConfig("dns_clear_cache", undefined, 3000);
      if (res.error) {
        return jsonResponse(500, "Internal Server Error", { ok: false, error: String(res.error) });
      }
      return jsonResponse(200, "OK", {
        ok: true,
        t: Date.now(),
      });
    }

    return jsonResponse(404, "Not Found", {
      ok: false,
      error: "Unknown endpoint: " + endpoint,
    });
  } catch (e) {
    return jsonResponse(500, "Internal Server Error", {
      ok: false,
      error: e && e.message ? String(e.message) : "Unhandled backend error",
    });
  }
})();
