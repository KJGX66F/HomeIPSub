// HomeIPSub · 家宽链式订阅（Cloudflare Worker 单文件版）
// CF 当大脑：定时/按需抓 VPN Gate 清单 + 免费前置池，生成 Mihomo 链式订阅；
// 用户的 Clash Verge / FlClash 导入后自己拨 OpenVPN（CF 不拨号、不经手流量）。
// 部署：粘贴到 Worker 即可；可选绑定 KV（变量名 SUB_KV）做缓存，可选环境变量
// SUB_TOKEN 给订阅加令牌。Cron 建议 */30 * * * * 预热缓存。

const FRONT_SOURCES = [
  "https://tian.zmxoo.xyz/subapi", // Global Access 公益订阅
  "https://735754647.github.io/Free-Nodes/clash.yaml",
  "https://cdn.jsdelivr.net/gh/sunmiao4458/free-proxy-airport@main/output/clash.yaml",
  "https://cdn.jsdelivr.net/gh/shaoyouvip/free@main/mihomo.yaml",
];
const VPNGATE_SOURCES = [
  "https://cdn.jsdelivr.net/gh/GeorgeXie2333/vpngate-list-mirror@main/latest.csv",
  "https://fastly.jsdelivr.net/gh/GeorgeXie2333/vpngate-list-mirror@main/latest.csv",
  "https://gcore.jsdelivr.net/gh/GeorgeXie2333/vpngate-list-mirror@main/latest.csv",
  "https://raw.githubusercontent.com/GeorgeXie2333/vpngate-list-mirror/main/latest.csv",
];
const CACHE_KEY = "homeipsub:v1";
const CACHE_TTL = 25 * 60; // 秒

let memCache = null; // {at, data}

async function fetchText(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "clash.meta" },
    });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.text();
  } finally {
    clearTimeout(t);
  }
}

// ---------- VPN Gate CSV ----------
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const RE_RESI = /^vpn\d{5,}|^vpnv\d+/i;

function b64decode(s) {
  const bin = atob(s.replace(/\s/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function extractBlock(cfg, tag) {
  const m = cfg.match(new RegExp("<" + tag + ">\\s*([\\s\\S]*?)\\s*</" + tag + ">"));
  return m ? m[1].trim() : "";
}

function parseHomeNodes(csvText) {
  const rows = parseCSV(csvText);
  const nodes = [];
  let headerSeen = false;
  for (const r of rows) {
    const host = (r[0] || "").replace(/^#/, "").trim();
    if (/^hostname$/i.test(host)) { headerSeen = true; continue; }
    if (!headerSeen || !host || host === "*" || r.length < 15) continue;
    if (/^public-vpn/i.test(host)) continue; // 大学集群排除
    if (!RE_RESI.test(host)) continue; // 只留疑似住宅
    let cfg = "";
    try { cfg = b64decode(r[14] || ""); } catch { continue; }
    const remote = cfg.match(/^\s*remote\s+(\S+)\s+(\d+)/m);
    const protoM = cfg.match(/^\s*proto\s+(\S+)/m);
    if (!remote) continue;
    const proto = protoM && /^tcp/i.test(protoM[1]) ? "tcp" : "udp";
    if (proto !== "tcp") continue; // 链式只用 TCP（前置只需转发 TCP）
    const ca = extractBlock(cfg, "ca"), cert = extractBlock(cfg, "cert"), key = extractBlock(cfg, "key");
    if (!ca || !cert || !key) continue;
    nodes.push({
      host, ip: r[1], score: parseInt(r[2]) || 0,
      country: (r[6] || "").toUpperCase(), sessions: parseInt(r[7]) || 0,
      uptimeDays: (parseInt(r[8]) || 0) / 86400000,
      port: parseInt(remote[2]), ca, cert, key,
    });
  }
  nodes.sort((a, b) => b.score - a.score);
  return nodes;
}

// ---------- 前置池：Clash YAML proxies 透传 ----------
function parseFrontProxies(text, limit = 30) {
  const lines = text.split("\n");
  let inProxies = false;
  const entries = [];
  let cur = null;
  const flush = () => { if (cur) { entries.push(cur); cur = null; } };
  for (const ln of lines) {
    const trim = ln.trim();
    if (!inProxies) {
      if (trim === "proxies:" && !/^\s/.test(ln)) inProxies = true;
      continue;
    }
    if (ln.length && !/^\s/.test(ln) && !ln.startsWith("-")) break;
    if (trim.startsWith("- ") || trim === "-") { flush(); cur = [ln]; }
    else if (cur) cur.push(ln);
  }
  flush();
  const out = [];
  for (const e of entries) {
    const block = e.join("\n");
    const tm = block.match(/(?:^|\s)type:\s*([a-z0-9-]+)/m);
    if (!tm || !["ss", "vmess", "vless", "trojan"].includes(tm[1])) continue;
    if (block.includes("0.0.0.0") || block.includes("microsoft.com")) continue;
    const name = "前置-" + String(out.length + 1).padStart(2, "0");
    const idx = e[0].indexOf("- ");
    const shift = 2 - idx;
    const norm = e.filter(l => l.trim()).map(l =>
      shift >= 0 ? " ".repeat(shift) + l : l.slice(Math.min(-shift, l.length - l.trimStart().length))
    ).join("\n").replace(/^(\s*-\s*name:\s*).*$/m, '$1"' + name + '"');
    out.push({ name, block: norm });
    if (out.length >= limit) break;
  }
  return out;
}

// ---------- 生成订阅 YAML ----------
function indent(s, pad) {
  return s.split("\n").map(l => pad + l.trimEnd()).join("\n");
}

function buildYAML(front, home) {
  let y = "";
  y += "# HomeIPSub 家宽链式订阅（前置 + 家宽，自动更新）\n";
  y += "# 志愿者节点会过期；不要登录重要账号。\n";
  y += "mode: rule\nipv6: false\nlog-level: warning\n";
  y += "dns:\n  enable: true\n  ipv6: false\n  enhanced-mode: redir-host\n  respect-rules: true\n";
  y += "  default-nameserver: [223.5.5.5, 119.29.29.29]\n";
  y += "  proxy-server-nameserver: [223.5.5.5, 119.29.29.29]\n";
  y += "  nameserver: [https://1.1.1.1/dns-query, https://8.8.8.8/dns-query]\n";
  y += "proxies:\n";
  for (const f of front) y += f.block + "\n";
  for (const h of home) {
    y += `  - name: "${h.name}"\n    type: openvpn\n    server: "${h.ip}"\n    port: ${h.port}\n`;
    y += "    proto: tcp\n    dev: tun\n    cipher: AES-128-CBC\n    data-ciphers: [AES-128-CBC]\n";
    y += "    auth: SHA1\n    udp: true\n    handshake-timeout: 15\n";
    y += '    dialer-proxy: "前置自动"\n';
    y += "    ca: |\n" + indent(h.ca, "      ") + "\n";
    y += "    cert: |\n" + indent(h.cert, "      ") + "\n";
    y += "    key: |\n" + indent(h.key, "      ") + "\n";
  }
  const homeNames = home.map(h => `      - "${h.name}"`).join("\n");
  y += "proxy-groups:\n";
  y += '  - name: "前置自动"\n    type: url-test\n    url: "http://www.gstatic.com/generate_204"\n    interval: 120\n    tolerance: 100\n    proxies:\n';
  y += front.map(f => `      - "${f.name}"`).join("\n") + "\n";
  y += '  - name: "家宽自动"\n    type: fallback\n    url: "http://www.gstatic.com/generate_204"\n    interval: 60\n    proxies:\n' + homeNames + "\n";
  y += '  - name: "家宽钉死"\n    type: select\n    proxies:\n' + homeNames + "\n";
  y += '  - name: "家宽手动"\n    type: select\n    proxies:\n      - "家宽自动"\n      - "家宽钉死"\n' + homeNames + "\n";
  y += 'rules:\n  - MATCH,家宽手动\n';
  return y;
}

async function buildData(env, frontOverrideURL) {
  // 家宽清单
  let csv = null, lastErr = null;
  for (const u of VPNGATE_SOURCES) {
    try { csv = await fetchText(u); break; } catch (e) { lastErr = e; }
  }
  if (!csv) throw new Error("VPN Gate 清单拉取失败: " + lastErr);
  const allHome = parseHomeNodes(csv);
  // 前置池
  const frontURLs = frontOverrideURL ? [frontOverrideURL] : FRONT_SOURCES;
  let front = [];
  for (const u of frontURLs) {
    try {
      front = parseFrontProxies(await fetchText(u), 30);
      if (front.length) break;
    } catch (e) { lastErr = e; }
  }
  if (!front.length) throw new Error("前置池拉取失败: " + lastErr);
  return { front, allHome, at: Date.now() };
}

async function getData(env, frontOverrideURL) {
  if (frontOverrideURL) return buildData(env, frontOverrideURL); // 用户前置不缓存
  const now = Date.now();
  if (memCache && now - memCache.at < CACHE_TTL * 1000) return memCache.data;
  if (env && env.SUB_KV) {
    try {
      const raw = await env.SUB_KV.get(CACHE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        if (now - data.at < CACHE_TTL * 1000) { memCache = { at: data.at, data }; return data; }
      }
    } catch {}
  }
  let data;
  try {
    data = await buildData(env, null);
  } catch (e) {
    // 源站全挂时发旧缓存，订阅链接永不返回错误（节点旧一点也比断订阅强）
    if (memCache) return memCache.data;
    if (env && env.SUB_KV) {
      try {
        const raw = await env.SUB_KV.get(CACHE_KEY);
        if (raw) return JSON.parse(raw);
      } catch {}
    }
    throw e;
  }
  memCache = { at: data.at, data };
  if (env && env.SUB_KV) {
    try { await env.SUB_KV.put(CACHE_KEY, JSON.stringify(data), { expirationTtl: 7 * 24 * 3600 }); } catch {}
  }
  return data;
}

function pickHome(allHome, cc) {
  const quota = { JP: 10, KR: 4, US: 4, GB: 2, DE: 2 };
  let picked = [];
  if (cc) {
    picked = allHome.filter(n => n.country === cc).slice(0, 12);
  } else {
    for (const [c, q] of Object.entries(quota)) {
      picked.push(...allHome.filter(n => n.country === c).slice(0, q));
    }
    if (picked.length < 10) {
      for (const n of allHome) {
        if (picked.length >= 12) break;
        if (!picked.includes(n)) picked.push(n);
      }
    }
  }
  const counters = {};
  return picked.map(n => {
    counters[n.country] = (counters[n.country] || 0) + 1;
    return { ...n, name: `${n.country}家宽-${String(counters[n.country]).padStart(2, "0")} ${n.ip}` };
  });
}

function panelHTML(origin, tokenQ) {
  const sub = origin + "/sub" + tokenQ;
  const imp = "clash://install-config?url=" + encodeURIComponent(sub);
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>HomeIPSub 家宽链式订阅</title>
<style>body{font-family:system-ui,sans-serif;margin:20px;line-height:1.7;color:#222;max-width:720px}
button{padding:10px 18px;margin:4px;cursor:pointer;font-size:15px}
code{background:#f0f0f0;padding:2px 6px;border-radius:4px;word-break:break-all}
.warn{background:#fff8e1;border:1px solid #e6c200;padding:10px;border-radius:8px}</style></head><body>
<h2>🏠 HomeIPSub 家宽链式订阅</h2>
<p>免费家宽 IP，链式自动衔接：前置节点自动选最快，家宽节点断线自动切备用。订阅每 30 分钟自动更新节点。</p>
<p><b>三步：</b>① 点「一键导入 Clash」或复制订阅链接 ② 在 Clash Verge / FlClash 里更新订阅 ③ 选「家宽自动」组，打开系统代理。</p>
<p><a href="${imp}"><button>一键导入 Clash</button></a>
<button onclick="navigator.clipboard.writeText('${sub}');this.textContent='已复制'">复制订阅链接</button></p>
<p>订阅链接：<code>${sub}</code></p>
<p>只要某个国家：链接后加 <code>?cc=JP</code>（JP/US/KR/GB/DE）。<br>
用自己的机场当前置：链接后加 <code>?front=你的Clash订阅链接</code>（每次拉取时现抓，不保存）。</p>
<div class="warn"><b>提醒：</b>VPN Gate 是志愿者免费节点，会掉线、IP 会变；「家宽自动」断线后新连接会自动切备用（约 1 分钟内），已有连接会断一次；注册账号请用「家宽钉死」组锁死一条。不要登录银行、支付和重要账号。</div>
<p style="color:#666;font-size:13px">本页由 Cloudflare Worker 生成，不经手你的流量；拨号在你自己的客户端完成。</p>
</body></html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const token = env && env.SUB_TOKEN;
    if (token && url.searchParams.get("token") !== token) {
      return new Response("unauthorized", { status: 401 });
    }
    const tokenQ = token ? "?token=" + encodeURIComponent(token) : "";
    if (url.pathname === "/" ) {
      return new Response(panelHTML(url.origin, tokenQ), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    if (url.pathname === "/sub") {
      try {
        const cc = (url.searchParams.get("cc") || "").toUpperCase();
        const frontOverride = url.searchParams.get("front") || null;
        const data = await getData(env, frontOverride);
        const home = pickHome(data.allHome, cc);
        if (!home.length) return new Response("no home nodes", { status: 503 });
        return new Response(buildYAML(data.front, home), {
          headers: {
            "Content-Type": "text/yaml; charset=utf-8",
            "Profile-Update-Interval": "1",
            "Profile-Title": "HomeIPSub",
            "Cache-Control": "public, max-age=300",
            "Content-Disposition": 'attachment; filename="HomeIPSub.yaml"',
          },
        });
      } catch (e) {
        return new Response("生成失败: " + e.message, { status: 502 });
      }
    }
    if (url.pathname === "/healthz") return new Response("ok");
    return new Response("not found", { status: 404 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(buildData(env, null).then(data => {
      memCache = { at: data.at, data };
      if (env && env.SUB_KV) {
        return env.SUB_KV.put(CACHE_KEY, JSON.stringify(data), { expirationTtl: 7 * 24 * 3600 });
      }
    }).catch(() => {}));
  },
};
